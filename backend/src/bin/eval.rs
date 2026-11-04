//! Prompt and quality evaluation for weekly plans.
//!
//!   cargo run --release --bin eval -- run [options]
//!   cargo run --release --bin eval -- compare <run-dir-a> <run-dir-b>
//!   cargo run --release --bin eval -- list
//!
//! `run` options:
//!   --scenarios <file>     scenario file (default eval/scenarios.json)
//!   --only <id,id>         run only these scenario ids
//!   --prompt <version>     prompt version (default $BITEWISE_PROMPT_VERSION or v3)
//!   --prompts-dir <dir>    load prompts from <dir>/<version>/ (edit without recompiling)
//!   --repeat <n>           runs per scenario (default 1)
//!   --no-variety-check     turn off server-side variety enforcement (prompt-only baseline)
//!   --no-catalog           free generation instead of choosing from the dish catalog
//!   --judge                score each plan with a second model (rubric, 1-5)
//!   --judge-model <ref>    model for the judge (default: the generation model)
//!   --demo                 use the built-in demo generator (no API calls)
//!   --out <dir>            parent directory for run folders (default eval/runs)
//!
//! Configuration (model, API key, timeouts) comes from the same .env and
//! environment variables as the server.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use bitewise_backend::ai::config::{build_backend, build_generator, AiSettings, ModeSetting};
use bitewise_backend::eval::{self, RunRecord, ScenarioFile};
use bitewise_backend::nutrition::{NutritionSource, StaticNutritionDb};
use bitewise_backend::recipes::catalog::Catalog;
use bitewise_backend::recipes::{MenuService, WeekRequest};

struct RunArgs {
    scenarios: PathBuf,
    only: Vec<String>,
    prompt: Option<String>,
    prompts_dir: Option<PathBuf>,
    repeat: usize,
    variety: bool,
    catalog: bool,
    judge: bool,
    judge_model: Option<String>,
    demo: bool,
    out: PathBuf,
}

fn usage() -> ! {
    eprintln!("usage:\n  eval run [--scenarios F] [--only a,b] [--prompt v3] [--prompts-dir D] [--repeat N] [--no-variety-check] [--no-catalog] [--judge] [--judge-model REF] [--demo] [--out D]\n  eval compare <run-dir-a> <run-dir-b>\n  eval list [--out D]");
    std::process::exit(2)
}

fn parse_run(args: &[String]) -> RunArgs {
    let mut a = RunArgs {
        scenarios: PathBuf::from("eval/scenarios.json"),
        only: vec![],
        prompt: None,
        prompts_dir: None,
        repeat: 1,
        variety: true,
        catalog: true,
        judge: false,
        judge_model: None,
        demo: false,
        out: PathBuf::from("eval/runs"),
    };
    let mut it = args.iter();
    while let Some(flag) = it.next() {
        let mut val = || it.next().cloned().unwrap_or_else(|| usage());
        match flag.as_str() {
            "--scenarios" => a.scenarios = PathBuf::from(val()),
            "--only" => a.only = val().split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(),
            "--prompt" => a.prompt = Some(val()),
            "--prompts-dir" => a.prompts_dir = Some(PathBuf::from(val())),
            "--repeat" => a.repeat = val().parse().unwrap_or_else(|_| usage()),
            "--no-variety-check" => a.variety = false,
            "--no-catalog" => a.catalog = false,
            "--judge" => a.judge = true,
            "--judge-model" => a.judge_model = Some(val()),
            "--demo" => a.demo = true,
            "--out" => a.out = PathBuf::from(val()),
            _ => usage(),
        }
    }
    a
}

fn read_records(dir: &Path) -> Result<Vec<RunRecord>, String> {
    let path = if dir.is_dir() { dir.join("results.jsonl") } else { dir.to_path_buf() };
    let text = std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    text.lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).map_err(|e| format!("{}: {e}", path.display()))).collect()
}

#[tokio::main]
async fn main() {
    let _ = dotenvy::from_filename(".env");
    let _ = dotenvy::from_filename("../.env");
    tracing_subscriber::fmt().with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "bitewise_backend=error".into())).init();

    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("run") => run(parse_run(&args[1..])).await,
        Some("compare") if args.len() == 3 => {
            let (a, b) = (PathBuf::from(&args[1]), PathBuf::from(&args[2]));
            match (read_records(&a), read_records(&b)) {
                (Ok(ra), Ok(rb)) => {
                    let name = |p: &Path| p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                    println!("{}", eval::compare(&name(&a), &ra, &name(&b), &rb));
                }
                (Err(e), _) | (_, Err(e)) => {
                    eprintln!("{e}");
                    std::process::exit(1)
                }
            }
        }
        Some("list") => {
            let out = if args.len() == 3 && args[1] == "--out" { PathBuf::from(&args[2]) } else { PathBuf::from("eval/runs") };
            let mut dirs: Vec<_> = std::fs::read_dir(&out).map(|r| r.flatten().map(|e| e.path()).collect()).unwrap_or_default();
            dirs.sort();
            for d in dirs {
                if let Ok(recs) = read_records(&d) {
                    let m = eval::means(&recs);
                    println!(
                        "{}  runs={} variety={:?} kcal_err%={:?} judge_variety={:?}",
                        d.display(),
                        recs.len(),
                        m.get("variety_violations"),
                        m.get("day_kcal_err_mean_pct"),
                        m.get("judge_variety")
                    );
                }
            }
        }
        _ => usage(),
    }
}

async fn run(a: RunArgs) {
    let file: ScenarioFile =
        match std::fs::read_to_string(&a.scenarios).map_err(|e| e.to_string()).and_then(|t| serde_json::from_str(&t).map_err(|e| e.to_string())) {
            Ok(f) => f,
            Err(e) => {
                eprintln!("cannot read {}: {e}", a.scenarios.display());
                std::process::exit(1)
            }
        };
    let scenarios: Vec<_> = file.scenarios.into_iter().filter(|s| a.only.is_empty() || a.only.contains(&s.id)).collect();
    if scenarios.is_empty() {
        eprintln!("no scenarios selected");
        std::process::exit(1)
    }

    let mut settings = match AiSettings::from_env() {
        Ok(s) => s,
        Err(e) => {
            eprintln!("configuration error: {e}");
            std::process::exit(1)
        }
    };
    if let Some(p) = &a.prompt {
        settings.prompt_version = p.clone();
    }
    if a.prompts_dir.is_some() {
        settings.prompts_dir = a.prompts_dir.clone();
    }
    settings.mode = if a.demo { ModeSetting::Demo } else { ModeSetting::Live };

    let db: Arc<dyn NutritionSource> = Arc::new(StaticNutritionDb::builtin());
    let built = match build_generator(&settings, db.clone()) {
        Ok(b) => b,
        Err(e) => {
            eprintln!("cannot build generator: {e}\n(use --demo to run without an API key)");
            std::process::exit(1)
        }
    };
    let source = built.generator.source();
    let version = if a.demo { "demo".to_string() } else { settings.prompt_version.clone() };
    let mut service = MenuService::new(built.generator, db.clone()).with_variety(a.variety);
    if a.catalog {
        service = service.with_catalog(Arc::new(Catalog::builtin()));
    }
    let judge_backend = if a.judge && !a.demo {
        match build_backend(a.judge_model.as_deref().unwrap_or(&settings.model_ref)) {
            Ok(b) => Some(b),
            Err(e) => {
                eprintln!("cannot build judge: {e}");
                std::process::exit(1)
            }
        }
    } else {
        None
    };

    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let run_dir = a.out.join(format!("{stamp}-{version}{}{}", if a.catalog { "" } else { "-nocatalog" }, if a.variety { "" } else { "-novariety" }));
    if let Err(e) = std::fs::create_dir_all(run_dir.join("plans")) {
        eprintln!("cannot create {}: {e}", run_dir.display());
        std::process::exit(1)
    }
    eprintln!(
        "model {} / prompt {} / catalog {} / variety check {} -> {}",
        source.model,
        version,
        if a.catalog { "on" } else { "off" },
        if a.variety { "on" } else { "off" },
        run_dir.display()
    );

    let mut records = Vec::new();
    for sc in &scenarios {
        for rep in 0..a.repeat {
            let req = WeekRequest {
                preferences: sc.preferences.clone(),
                daily_targets: sc.daily_targets.clone(),
                meal_slots: sc.meal_slots.clone(),
                days: sc.days,
                variation: 1 + rep as u64 * 101,
                avoid_recipe_names: vec![],
                request: sc.request.clone(),
            };
            let before = built.usage.as_ref().map(|u| u.snapshot());
            let started = Instant::now();
            let result = service.generate_week_with_stats(&req).await;
            let elapsed = started.elapsed().as_secs_f64();
            let usage = match (&built.usage, before) {
                (Some(u), Some(b)) => Some(u.snapshot().since(b)),
                _ => None,
            };
            let record = match result {
                Ok((plan, stats)) => {
                    let cells = eval::cells(&plan, db.as_ref());
                    let mut metrics = eval::score(&plan, sc, db.as_ref(), elapsed, usage);
                    if let Some(j) = &judge_backend {
                        match eval::judge(j, sc, &cells).await {
                            Ok(s) => metrics.judge = Some(s),
                            Err(e) => eprintln!("  judge failed for {}: {e}", sc.id),
                        }
                    }
                    let plan_path = run_dir.join("plans").join(format!("{}-{}.json", sc.id, rep + 1));
                    let _ = std::fs::write(&plan_path, serde_json::to_string_pretty(&plan).unwrap_or_default());
                    eprintln!(
                        "  {:<24} {:>5.1}s  top protein {:<12} max/day {}  max/wk {}  kcal err {:>4.1}%",
                        sc.id,
                        elapsed,
                        metrics.top_protein.clone().unwrap_or_else(|| "-".into()),
                        metrics.max_protein_per_day,
                        metrics.max_protein_per_week,
                        metrics.day_kcal_err_mean_pct
                    );
                    RunRecord {
                        scenario: sc.id.clone(),
                        repeat: rep,
                        prompt_version: version.clone(),
                        model: source.model.clone(),
                        variety_check: a.variety,
                        error: None,
                        stats: Some(stats),
                        metrics: Some(metrics),
                        cells,
                    }
                }
                Err(e) => {
                    eprintln!("  {:<24} FAILED: {e}", sc.id);
                    RunRecord {
                        scenario: sc.id.clone(),
                        repeat: rep,
                        prompt_version: version.clone(),
                        model: source.model.clone(),
                        variety_check: a.variety,
                        error: Some(e.to_string()),
                        stats: None,
                        metrics: None,
                        cells: vec![],
                    }
                }
            };
            records.push(record);
        }
    }

    let jsonl: String = records.iter().map(|r| serde_json::to_string(r).unwrap_or_default() + "\n").collect();
    let _ = std::fs::write(run_dir.join("results.jsonl"), jsonl);
    let mut card = format!(
        "# Eval {}\n\nModel `{}`, prompt `{}`, variety check {}.\n\n",
        run_dir.display(),
        source.model,
        version,
        if a.variety { "on" } else { "off" }
    );
    card.push_str(&eval::scorecard(&records));
    let missing = eval::missing_ingredients(&records);
    if !missing.is_empty() {
        card.push_str("\n## Ingredients without nutrition data\n\n");
        for (name, n) in missing.iter().take(30) {
            card.push_str(&format!("- {name} ({n} run{})\n", if *n == 1 { "" } else { "s" }));
        }
    }
    if let Some(u) = &built.usage {
        let t = u.snapshot();
        card.push_str(&format!(
            "\nTotals: {} model calls ({} failed, {} invalid responses), {} input and {} output tokens{}.\n",
            t.calls,
            t.failed_calls,
            t.invalid_responses,
            t.input_tokens,
            t.output_tokens,
            if t.unreported > 0 { format!(", {} calls without token counts", t.unreported) } else { String::new() }
        ));
    }
    let _ = std::fs::write(run_dir.join("scorecard.md"), &card);
    println!("{card}");
}
