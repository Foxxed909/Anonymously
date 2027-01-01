#!/usr/bin/env python3
"""Memory of the same UI in Heddle's window and in an Electron window (Linux).

Usage: xvfb-run -a python3 bench/memory.py target/release/anonymously path/to/electron

Sums PSS, which splits shared pages fairly between processes, over each
app's whole process tree. The Electron window loads the very same page from a
Heddle core; that core is not counted against Electron.
"""
import os, pathlib, shutil, signal, subprocess, sys, tempfile, time

binary, electron = (os.path.abspath(p) for p in sys.argv[1:3])
root = pathlib.Path(tempfile.mkdtemp(prefix="anonymously-bench-"))
env = {**os.environ, "HEDDLE_DATA_DIR": str(root / "data"), "HOME": str(root)}


def tree(pids):
    children = {}
    for p in pathlib.Path("/proc").glob("[0-9]*"):
        try:
            children.setdefault(int((p / "stat").read_text().rsplit(")", 1)[1].split()[1]), []).append(int(p.name))
        except OSError:
            pass
    todo, seen = list(pids), set()
    while todo:
        pid = todo.pop()
        if pid not in seen:
            seen.add(pid)
            todo += children.get(pid, [])
    return seen


def pss(pids):
    total, count = 0, 0
    for pid in tree(pids):
        try:
            for line in open(f"/proc/{pid}/smaps_rollup"):
                if line.startswith("Pss:"):
                    total, count = total + int(line.split()[1]), count + 1
        except OSError:
            pass
    return total / 1024, count


def report(name, pids):
    mb, n = pss(pids)
    print(f"{name:<44}{mb:7.1f} MB  {n} processes", flush=True)


try:
    url = subprocess.check_output([binary, "serve"], env=env, text=True).strip()
    core = int(__import__("json").loads((root / "data/core.json").read_text())["pid"])
    app = root / "app"
    app.mkdir()
    (app / "package.json").write_text('{"name":"baseline","main":"main.js"}')
    (app / "main.js").write_text(
        "const {app,BrowserWindow}=require('electron');let w;"
        "if(process.env.BENCH_NO_GPU)app.disableHardwareAcceleration();"
        "app.whenReady().then(()=>{w=new BrowserWindow({width:1360,height:860});w.loadURL(process.env.BENCH_URL)});"
        "app.on('window-all-closed',()=>{});process.on('SIGUSR2',()=>w.close())"
    )
    for label, extra in (("GPU off (default)", {}), ("GPU on", {"HEDDLE_GPU": "1"})):
        window = subprocess.Popen([binary], env={**env, **extra}, stderr=subprocess.DEVNULL)
        time.sleep(6)
        assert window.poll() is None, "the window closed by itself"
        report(f"Heddle, window open, {label}", [core, window.pid])
        window.terminate()
        window.wait()
    time.sleep(1)
    report("Heddle, window closed", [core])
    for label, extra in (("GPU off", {"BENCH_NO_GPU": "1"}), ("GPU on (default)", {})):
        base = subprocess.Popen([electron, "--no-sandbox", str(app)], env={**env, "BENCH_URL": url, **extra}, stderr=subprocess.DEVNULL)
        time.sleep(6)
        assert base.poll() is None, "Electron did not start"
        report(f"Electron, window open, {label}", [base.pid])
        base.send_signal(signal.SIGUSR2)
        time.sleep(2)
        report(f"Electron, window closed, {label}", [base.pid])
        base.terminate()
        base.wait()
finally:
    subprocess.run([binary, "quit"], env=env)
    time.sleep(0.5)
    shutil.rmtree(root, ignore_errors=True)
