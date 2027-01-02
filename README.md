# Anonymously

An agentic development environment. Every agent is a string on a loom: it leaves your branch, hums while it works, goes slack when it needs you, and is tied back in when you merge.

**[Try it in your browser](https://foxxed909.github.io/Anonymously/)**, with simulated agents and nothing to install.

![The home view in liquid metal, with a drop for every running agent](docs/home.jpg)

## Put them on one task, and keep the best answer

Give the same task to several agents. Face-off puts their answers next to each other: what each one changed, how long it worked and what it cost. Say which command tells right from wrong, such as `npm test`, and it runs in the worktree of each. Merge the one you like best, and the others are put away, not thrown away.

![Three answers to one task. One fails the tests, and the smallest change that passes is marked](docs/face-off.jpg)

## Hear it, and see what it adds up to

Turn on **Listen** and the loom plays. A string hums while its agent works, sinks below its note when it needs you, and resolves when you merge it. You know how things stand without looking. Move across the strings to play them yourself.

Everything your agents did becomes a piece of **cloth**. Each agent has its own weave, longer work makes a wider band, gold marks a checkpoint, and work you never merged frays. Save it as a picture.

![A cloth woven from twelve threads, with a different pattern for each agent](docs/cloth.jpg)

## What it does

- **Runs agents side by side.** Claude Code, Codex, Gemini, OpenCode or a plain shell, each in its own Git worktree. Pick the model, effort and permissions per agent, put several on one task, or save them as a crew.
- **Reads like a conversation.** Claude Code and Codex threads show as a chat with folded steps, edits and code. One click shows the terminal underneath. Messages you send while an agent is busy wait their turn. Until then you can change them, or send them at once. Attach files by dropping them in, and search what was said.
- **Asks you in one place.** When Claude Code wants to use a tool you see what it is, and allow or deny it there. Agents that wait for you are listed on the Agents board and in the top bar.
- **Takes your review.** See everything a thread changed, or only what its latest turn did. Comment on changed lines and send the comments together, or undo one file.
- **Gets worktrees ready.** Have a command such as `pnpm install` run in each new worktree before the agent starts.
- **Answers on the side.** Write `/side` and a question, and a second agent answers it with the conversation so far, while the first works on undisturbed. It cannot use Claude Code's editing tools, and runs Codex read-only. One click brings the answer back.
- **Looks after pull requests.** Watch one, and its agent is told when checks fail, the branch conflicts or a member asks for changes. It gives up after five tries without success, and comments by others are never passed on to it. Needs the GitHub CLI.
- **Stays tidy.** Snooze a thread until a time or until it needs you, or settle it once it is done. Nothing is deleted.
- **Compares answers.** Run your tests on every answer to one task, see them side by side down to the line, and merge the best.
- **Conducts.** A conductor splits up a task and starts other threads. You approve every thread and message, unless you turn that off.
- **Hands over.** Move a thread to another agent, model or account. Between Claude Code accounts the whole conversation goes along; other agents get a summary.
- **Lets you go back.** When an agent pauses, its files are saved as a checkpoint. Look at any of them, or return to it. The present is saved first.
- **Warns about collisions.** Files that another thread also changed are marked before you merge. A merge that conflicts is undone and names the files.
- **Keeps count.** Context and cost per thread, usage per day, model and project, warnings before a limit, and the option to continue once it resets, even if you closed the app meanwhile.
- **Brings the tools along.** Files with an editor, history and commits, GitHub pull requests and issues, scripts, ports and Docker, a task list, snippets, and the files agents read.
- **Fits around you.** Give a thread its own window, choose your own shortcuts, pick one of five themes, and hang a picture behind it all.
- **Keeps working without a window.** Close it and the agents carry on. Open it again and their output is still there. A notification tells you when one is done or needs you.

![A thread asking to run a command, with a message waiting](docs/thread.jpg)

## Install

Take the file for your computer from [Releases](https://github.com/Foxxed909/Anonymously/releases). Each is a few megabytes.

| Your computer | Download |
|---|---|
| Mac, Apple or Intel | `.dmg` |
| Windows 10 or 11, 64-bit | `-setup.exe` |
| Ubuntu 22.04 or later, Debian 12 or later | `.deb` |
| Another Linux on x86-64 | `.tar.gz`, then run `./install.sh`. It needs WebKitGTK 4.1 |

They are not signed by a registered developer, so your system warns you the first time. On a Mac, open the app once and then choose Open Anyway in System Settings, Privacy & Security. On Windows, choose More info, then Run anyway.

You also need Git and the agents you want to use. Anonymously tells you when a new version is out; install it over the old one. For that it asks GitHub for the latest version about twice a day, which you can turn off under Settings, Alerts and power.

## Build and run

You need Rust 1.89+, Node 22+ and Git. On Linux also `libwebkit2gtk-4.1-dev` and `libxdo-dev`; on Windows the WebView2 runtime, which Windows 11 includes.

```bash
(cd ui && npm ci --legacy-peer-deps && npm run build)
cargo build --release
./target/release/anonymously          # open the window
./target/release/anonymously serve    # or print a link for your browser
./target/release/anonymously quit     # stop every agent
```

Keep `anonymously` and `anonymously-window` in the same folder.

| Keys | |
|---|---|
| Ctrl+Shift+N, ⌘N | New thread |
| Ctrl+Shift+K, ⌘K | Find threads, actions and output |
| Ctrl+Shift+D, ⌘D | Show or hide changes |
| Ctrl+Shift+P, ⌘P | Open the thread in its own window |
| Alt+1 to 9 | Go to a thread. Add Shift to show it beside the others |

Change them in Settings, Shortcuts.

### In a web page, with simulated agents

`npm run demo` in `ui` builds the real interface on a core that only pretends. Nothing runs and nothing leaves the page, so it can be put on any web server, or used to work on the interface without Rust. The result is in `ui/demo`. `demo.yml` puts it [online](https://foxxed909.github.io/Anonymously/) after every merge.

### Your own agents

Add them to `agents.json` in the data folder (`~/.local/share/anonymously`, `~/Library/Application Support/anonymously` or `%LOCALAPPDATA%\anonymously`):

```json
[{ "id": "aider", "name": "Aider", "program": "aider", "start": ["--message", "{task}"], "resume": [] }]
```

### Set-up for new worktrees

Choose a command per project under Settings, Agents. A repository can suggest one in `.anonymously/project.json`:

```json
{ "setup": "pnpm install" }
```

You are shown the exact command, and nothing runs until you agree. If the repository later suggests another one, yours stays. The command can use `ANONYMOUSLY_PROJECT`, the path of your own checkout.

## Heddle, the framework underneath

`crates/heddle` and `crates/heddle-window` do not know about agents. Heddle splits a desktop app into a small native **core**, which owns state, processes and terminals, and a disposable **window**, which is the webview your system already has (through [wry](https://github.com/tauri-apps/wry), the library Tauri uses).

```rust
heddle::App::new("notes")
    .assets(|path| Ui::get(path).map(|f| f.data))
    .command("add", |core, note: Note| { core.emit("added", &note); Ok(()) })
    .on_exit(|core, terminal, code| { /* … */ })
    .serve(|_core| {})
```

Built in: typed commands, events, terminals with replay and back-pressure, single instance, re-attach, and running in a browser.

### Memory

The same page in both, on Linux x86-64 with WebKitGTK 2.52 and Electron 43, under Xvfb without a GPU. PSS over each app's process tree, one run, from `bench/memory.py`:

| | Window open | Window closed, still working |
|---|---|---|
| Heddle | 237 MB | 2.7 MB |
| Electron, GPU off | 244 MB | 181 MB |
| Electron, default | 313 MB | 242 MB |

With a window open the difference is modest, because a webview is a webview. With `HEDDLE_GPU=1` WebKitGTK used 417 MB here, more than Electron, which is why it is off on Linux. The real gain is that the window is optional.

Electron is still the better choice when you need the same browser engine everywhere, auto-update, tray icons, or its mature ecosystem. Heddle has none of those.

### Security

The core listens on 127.0.0.1 only. Its socket needs a random 256-bit token kept in a file only you can read, and checks the page's origin and host. Anyone with the link from `serve` can run commands as you, so treat it like a password.

## Limits

- Claude Code reports by itself when it waits for you. For other agents that is read from what they print, so an unusual prompt can be missed.
- Conversations, tool approval, context and cost need Claude Code; Codex has the conversation and its limits. Of the agents, only Claude Code has been tried with the current version, against a stand-in for its API.
- Costs are what the tokens would cost through the API, not what a subscription charges.
- Agents run with your permissions. A worktree keeps their edits apart; it is not a sandbox.
- A side chat in Claude Code can still run commands that you allow, and a command can change files.
- Checkpoints leave out files that Git ignores.
- A check in Face-off runs what the agents wrote, with your permissions, for up to ten minutes each. A suggestion means that an answer passes your command with the fewest changed lines, not that it is good.
- The interface has been used on Linux. On Windows and macOS, CI installs the app and checks that its window opens, no more.

## Tests

```bash
cargo test --workspace
(cd ui && npm test)
node e2e/behaviour.mjs target/release/anonymously   # Linux and macOS
node e2e/run.mjs target/release/anonymously         # needs Playwright
(cd ui && npm run demo) && node e2e/demo.mjs          # the web page; add `ui/demo docs` for new pictures
```

### Making a release

Set the version in `Cargo.toml`, run `cargo check` so that `Cargo.lock` follows, and merge that into `main`. Then open Actions, Installers, Run workflow, tick Publish and run it on `main`. The [workflow](.github/workflows/installers.yml) builds every package, installs and starts each one, and publishes them as a release with a tag of its own. Pushing a tag such as `v0.2.0` does the same. The scripts are in `package`.

MIT. The bundled typefaces, Instrument Sans and Recursive Mono, are under the SIL Open Font License ([1](ui/public/instrument-sans-licence.txt), [2](ui/public/recursive-LICENSE.txt)).
