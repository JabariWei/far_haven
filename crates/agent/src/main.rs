mod chat;
mod fs_safe;
mod project;
mod pty;
mod sha256;

use std::env;

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("--help" | "-h") => {
            println!("goldcage-agent <pty <slot> <cols> <rows> | chat | project [--serve]>");
        }
        Some("pty") => {
            let code = pty::run_cli(&args[1..]);
            std::process::exit(code);
        }
        Some("chat") => {
            let code = chat::run_cli();
            std::process::exit(code);
        }
        Some("project") => {
            let code = if args.get(1).map(String::as_str) == Some("--serve") && args.len() == 2 {
                project::serve_stdio()
            } else if args.len() == 1 {
                project::run_once_stdio()
            } else {
                eprintln!("usage: goldcage-agent project [--serve]");
                2
            };
            std::process::exit(code);
        }
        _ => {
            eprintln!("usage: goldcage-agent <pty <slot> <cols> <rows> | chat | project [--serve]>");
            std::process::exit(2);
        }
    }
}
