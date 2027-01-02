//! Everything the app does with Git, through the user's own `git`.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

fn command(dir: &Path) -> Command {
    let mut c = heddle::helper("git");
    c.current_dir(dir).stdin(Stdio::null()).env("GIT_TERMINAL_PROMPT", "0").env("LC_ALL", "C");
    // The app may itself have been started from a Git hook.
    for key in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"] {
        c.env_remove(key);
    }
    c
}

fn finish(mut c: Command) -> Result<Vec<u8>, String> {
    let out = c.output().map_err(|e| format!("Could not run git: {e}"))?;
    if out.status.success() {
        return Ok(out.stdout);
    }
    let text = |b: &[u8]| String::from_utf8_lossy(b).trim().to_owned();
    let (err, std) = (text(&out.stderr), text(&out.stdout));
    Err(if err.is_empty() { std } else { err })
}

pub fn run(dir: &Path, args: &[&str]) -> Result<String, String> {
    let mut c = command(dir);
    c.args(args);
    Ok(String::from_utf8_lossy(&finish(c)?).trim_end().to_owned())
}

/// Top folder and current branch of the repository containing `path`.
pub fn open(path: &Path) -> Result<(PathBuf, String), String> {
    if !path.is_dir() {
        return Err(format!("{} is not a folder", path.display()));
    }
    let root = run(path, &["rev-parse", "--show-toplevel"])
        .map_err(|_| format!("{} is not a Git repository. Run git init there first.", path.display()))?;
    let root = PathBuf::from(root);
    run(&root, &["rev-parse", "--verify", "HEAD"])
        .map_err(|_| "This repository has no commits yet. Make a first commit, then open it again.".to_string())?;
    let branch = branch(&root);
    Ok((root, branch))
}

pub fn branch(dir: &Path) -> String {
    run(dir, &["symbolic-ref", "--short", "HEAD"]).unwrap_or_else(|_| "detached".into())
}

pub fn head(dir: &Path) -> Result<String, String> {
    run(dir, &["rev-parse", "HEAD"])
}

pub fn add_worktree(repo: &Path, at: &Path, branch: &str) -> Result<(), String> {
    run(repo, &["worktree", "add", "-b", branch, "--", &at.to_string_lossy(), "HEAD"]).map(drop)
}

fn has_worktree(repo: &Path, at: &Path) -> bool {
    let real = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let at = real(at);
    run(repo, &["worktree", "list", "--porcelain"])
        .is_ok_and(|all| all.lines().filter_map(|l| l.strip_prefix("worktree ")).any(|p| real(Path::new(p)) == at))
}

/// `at` must be a folder this app made: it is deleted even if Git no longer
/// knows it, for example because the repository was cloned again.
pub fn remove_worktree(repo: &Path, at: &Path, branch: &str) -> Result<(), String> {
    if at.exists() && has_worktree(repo, at) {
        run(repo, &["worktree", "remove", "--force", "--", &at.to_string_lossy()])?;
    } else {
        if at.exists() {
            std::fs::remove_dir_all(at).map_err(|e| format!("Could not delete {}: {e}", at.display()))?;
        }
        let _ = run(repo, &["worktree", "prune"]);
    }
    let _ = run(repo, &["branch", "-D", "--", branch]);
    Ok(())
}

/// Store the folder exactly as it is now, new files included, as a tree.
/// The real index is not touched.
pub fn snapshot(dir: &Path) -> Result<String, String> {
    static N: AtomicU64 = AtomicU64::new(0);
    let index = std::env::temp_dir().join(format!("anonymously-{}-{}.index", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    // Starting from the real index saves re-hashing unchanged files.
    if let Ok(real) = run(dir, &["rev-parse", "--path-format=absolute", "--git-path", "index"]) {
        let _ = std::fs::copy(real, &index);
    }
    let step = |args: &[&str]| {
        let mut c = command(dir);
        c.args(args).env("GIT_INDEX_FILE", &index);
        finish(c)
    };
    let tree = step(&["add", "-A", "--", ":/"]).and_then(|_| step(&["write-tree"]));
    let _ = std::fs::remove_file(&index);
    Ok(String::from_utf8_lossy(&tree?).trim().to_owned())
}

pub fn tree_of(dir: &Path, commit: &str) -> Result<String, String> {
    run(dir, &["rev-parse", &format!("{commit}^{{tree}}")])
}

/// Wrap a tree in a commit and keep it alive under a private ref.
pub fn keep(dir: &Path, tree: &str, parent: &str, label: &str, name: &str) -> Result<String, String> {
    let mut c = command(dir);
    c.args(["commit-tree", tree, "-p", parent, "-m", label]);
    for who in ["AUTHOR", "COMMITTER"] {
        c.env(format!("GIT_{who}_NAME"), "Anonymously").env(format!("GIT_{who}_EMAIL"), "checkpoint@localhost");
    }
    let commit = String::from_utf8_lossy(&finish(c)?).trim().to_owned();
    run(dir, &["update-ref", name, &commit])?;
    Ok(commit)
}

pub fn drop_refs(dir: &Path, prefix: &str) {
    let Ok(refs) = run(dir, &["for-each-ref", "--format=%(refname)", prefix]) else { return };
    for name in refs.lines() {
        let _ = run(dir, &["update-ref", "-d", name]);
    }
}

/// Make the files match `tree` without moving the branch.
pub fn restore(dir: &Path, tree: &str) -> Result<(), String> {
    // Staging everything first lets read-tree delete files made since.
    run(dir, &["add", "-A", "--", ":/"])?;
    run(dir, &["read-tree", "--reset", "-u", tree])?;
    run(dir, &["reset", "-q"]).map(drop)
}

/// Put one file back to how it was in `commit`, or delete it if it was not there.
pub fn revert(dir: &Path, commit: &str, path: &str) -> Result<(), String> {
    // To Git, an empty path means every file.
    if path.is_empty() || Path::new(path).components().any(|c| !matches!(c, std::path::Component::Normal(_))) {
        return Err("That file is outside this folder".into());
    }
    let literal = format!(":(top,literal){path}");
    if run(dir, &["ls-tree", "--name-only", commit, "--", &literal]).is_ok_and(|t| !t.is_empty()) {
        return run(dir, &["restore", "--source", commit, "--staged", "--worktree", "--", &literal]).map(drop);
    }
    let _ = run(dir, &["rm", "-q", "--cached", "--ignore-unmatch", "--", &literal]);
    match std::fs::remove_file(dir.join(path)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct Change {
    pub path: String,
    /// `None` for binary files.
    pub added: Option<u32>,
    pub removed: Option<u32>,
}

pub fn changes(dir: &Path, from: &str, to: &str) -> Result<Vec<Change>, String> {
    let mut c = command(dir);
    c.args(["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", from, to]);
    Ok(parse_numstat(&String::from_utf8_lossy(&finish(c)?)))
}

fn parse_numstat(raw: &str) -> Vec<Change> {
    raw.split('\0')
        .filter_map(|record| {
            let mut parts = record.splitn(3, '\t');
            let (added, removed, path) = (parts.next()?, parts.next()?, parts.next()?);
            Some(Change { path: path.into(), added: added.parse().ok(), removed: removed.parse().ok() })
        })
        .collect()
}

pub fn diff(dir: &Path, from: &str, to: &str, path: &str) -> Result<String, String> {
    let literal = format!(":(top,literal){path}");
    run(dir, &["diff", "--no-color", "--no-ext-diff", "--no-renames", from, to, "--", &literal])
}

/// Commit everything in the worktree, if there is anything to commit.
pub fn commit_all(dir: &Path, message: &str) -> Result<(), String> {
    run(dir, &["add", "-A", "--", ":/"])?;
    if run(dir, &["diff", "--cached", "--quiet"]).is_ok() {
        return Ok(());
    }
    run(dir, &["commit", "-q", "-m", message]).map(drop)
}

/// Merge into the branch checked out in `repo`. A conflicting merge is undone
/// and the files that clash are named.
pub fn merge(repo: &Path, branch: &str, message: &str) -> Result<(), String> {
    let busy = run(repo, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_ok();
    if busy {
        return Err("A merge is already in progress in this repository. Finish or abort it first.".into());
    }
    let Err(error) = run(repo, &["merge", "--no-ff", "-m", message, branch]) else { return Ok(()) };
    let clashing = run(repo, &["diff", "--name-only", "--diff-filter=U"]).unwrap_or_default();
    let started = run(repo, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_ok();
    if started {
        run(repo, &["merge", "--abort"])?;
    }
    if clashing.is_empty() {
        return Err(error);
    }
    Err(format!("Nothing was merged. These files conflict: {}", clashing.lines().collect::<Vec<_>>().join(", ")))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Repo(PathBuf);
    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    impl Repo {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("anonymously-test-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            let root = dir.join("repo");
            std::fs::create_dir_all(&root).unwrap();
            for args in [
                &["init", "-q", "-b", "main"][..],
                &["config", "user.name", "T"],
                &["config", "user.email", "t@localhost"],
                // Git for Windows turns LF into CRLF on checkout by default. That is
                // the user's choice to make; these tests compare exact bytes.
                &["config", "core.autocrlf", "false"],
                &["config", "commit.gpgsign", "false"],
            ] {
                run(&root, args).unwrap();
            }
            std::fs::write(root.join("a.txt"), "one\ntwo\n").unwrap();
            commit_all(&root, "first").unwrap();
            Repo(dir)
        }
        fn root(&self) -> PathBuf {
            self.0.join("repo")
        }
        fn tree(&self) -> PathBuf {
            let at = self.0.join("wt");
            add_worktree(&self.root(), &at, "loom/x").unwrap();
            at
        }
    }

    #[test]
    fn snapshot_sees_new_files_and_leaves_the_index_alone() {
        let repo = Repo::new("snapshot");
        let wt = repo.tree();
        let base = head(&wt).unwrap();
        std::fs::write(wt.join("new file.txt"), "hi\n").unwrap();
        let tree = snapshot(&wt).unwrap();
        assert_eq!(changes(&wt, &base, &tree).unwrap(), [Change { path: "new file.txt".into(), added: Some(1), removed: Some(0) }]);
        assert_eq!(run(&wt, &["status", "--porcelain"]).unwrap(), "?? \"new file.txt\"");
        assert!(diff(&wt, &base, &tree, "new file.txt").unwrap().contains("+hi"));
    }

    #[test]
    fn restore_brings_back_deleted_files_and_removes_later_ones() {
        let repo = Repo::new("restore");
        let wt = repo.tree();
        std::fs::write(wt.join("a.txt"), "edited\n").unwrap();
        let then = snapshot(&wt).unwrap();
        std::fs::remove_file(wt.join("a.txt")).unwrap();
        std::fs::write(wt.join("later.txt"), "x").unwrap();
        let before = head(&wt).unwrap();
        restore(&wt, &then).unwrap();
        assert_eq!(std::fs::read_to_string(wt.join("a.txt")).unwrap(), "edited\n");
        assert!(!wt.join("later.txt").exists());
        assert_eq!(head(&wt).unwrap(), before);
        assert_eq!(snapshot(&wt).unwrap(), then);
    }

    #[test]
    fn revert_undoes_one_file_and_leaves_the_rest() {
        let repo = Repo::new("revert");
        let wt = repo.tree();
        let base = head(&wt).unwrap();
        std::fs::write(wt.join("a.txt"), "edited\n").unwrap();
        std::fs::write(wt.join("new.txt"), "new\n").unwrap();
        std::fs::write(wt.join("other.txt"), "other\n").unwrap();
        // Also when the agent has committed its work.
        commit_all(&wt, "work").unwrap();
        revert(&wt, &base, "a.txt").unwrap();
        revert(&wt, &base, "new.txt").unwrap();
        assert!(revert(&wt, &base, "../repo/a.txt").is_err());
        assert!(revert(&wt, &base, "").is_err());
        assert!(wt.join("other.txt").exists());
        assert_eq!(std::fs::read_to_string(wt.join("a.txt")).unwrap(), "one\ntwo\n");
        let left = changes(&wt, &base, &snapshot(&wt).unwrap()).unwrap();
        assert_eq!(left.iter().map(|c| c.path.as_str()).collect::<Vec<_>>(), ["other.txt"]);
    }

    #[test]
    fn a_conflicting_merge_leaves_the_repository_clean() {
        let repo = Repo::new("conflict");
        let (root, wt) = (repo.root(), repo.tree());
        std::fs::write(wt.join("a.txt"), "theirs\n").unwrap();
        commit_all(&wt, "theirs").unwrap();
        std::fs::write(root.join("a.txt"), "ours\n").unwrap();
        commit_all(&root, "ours").unwrap();
        let error = merge(&root, "loom/x", "m").unwrap_err();
        assert!(error.contains("a.txt"), "{error}");
        assert_eq!(run(&root, &["status", "--porcelain"]).unwrap(), "");
    }

    #[test]
    fn a_worktree_git_has_forgotten_can_still_be_removed() {
        let repo = Repo::new("forgotten");
        let (root, wt) = (repo.root(), repo.tree());
        std::fs::remove_dir_all(root.join(".git").join("worktrees")).unwrap();
        remove_worktree(&root, &wt, "loom/x").unwrap();
        assert!(!wt.exists());
        assert!(root.join("a.txt").exists());
        assert_eq!(run(&root, &["branch", "--list", "loom/x"]).unwrap(), "");
    }

    #[test]
    fn merge_then_remove_cleans_up() {
        let repo = Repo::new("merge");
        let (root, wt) = (repo.root(), repo.tree());
        std::fs::write(wt.join("b.txt"), "b").unwrap();
        commit_all(&wt, "b").unwrap();
        merge(&root, "loom/x", "m").unwrap();
        assert!(root.join("b.txt").exists());
        remove_worktree(&root, &wt, "loom/x").unwrap();
        assert!(!wt.exists());
        assert_eq!(run(&root, &["branch", "--list", "loom/x"]).unwrap(), "");
    }
}
