use super::*;
use std::{fs, path::PathBuf};

struct Temp(PathBuf);

#[test]
fn markdown_export_preserves_other_extensions_and_roundtrips_unicode() {
    let dir = Temp::new();
    let original = dir.0.join("chat.jsonl");
    fs::write(&original, "original").unwrap();
    assert!(files::save_markdown(&original, "# Wrong").is_err());
    assert_eq!(fs::read_to_string(&original).unwrap(), "original");
    let target = dir.0.join("青柠报表.md");
    let export = "# 青柠报表\n\n## Claude\n\nDone\n";
    files::save_markdown(&target, export).unwrap();
    assert_eq!(fs::read_to_string(&target).unwrap(), export);
    files::save_markdown(&target, "# Updated").unwrap();
    assert_eq!(fs::read_to_string(&target).unwrap(), "# Updated");
}

#[test]
fn stylesheet_exports_keep_their_own_limit_and_never_replace_an_implicit_name() {
    let dir = Temp::new();
    let short = dir.0.join("fog.css");
    let path = dir.0.join("fog.ccg.css");
    let big = "a".repeat(11_300_000);
    files::save_style(&short, &big).unwrap();
    assert!(!short.exists());
    assert_eq!(fs::metadata(&path).unwrap().len(), big.len() as u64);
    assert_eq!(files::read(&path).unwrap_err(), "too_large");
    assert_eq!(files::save_style(&short, "new").unwrap_err(), "conflict");
    files::save_style(&path, "new").unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "new");
}

impl Temp {
    fn new() -> Self {
        let id = unsafe { windows::Win32::System::Com::CoCreateGuid() }.unwrap();
        let root = std::env::temp_dir().join(format!("ccg-settings-{id:?}"));
        fs::create_dir(&root).unwrap();
        Self(root)
    }

    fn roots(&self) -> Roots {
        let project = self.0.join("repo");
        fs::create_dir_all(project.join(".git")).unwrap();
        Roots {
            config: self.0.join("config"),
            project: Some(project),
            memory: Some(self.0.join("memory")),
        }
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn writes_are_bounded_atomic_and_compare_the_latest_original() {
    let temp = Temp::new();
    let path = temp.0.join("config/settings.json");
    assert_eq!(files::read(&path).unwrap(), None);
    files::write(&path, None, "first").unwrap();
    assert_eq!(files::write(&path, None, "oops").unwrap_err(), "conflict");
    files::write(&path, Some("first"), "second").unwrap();
    assert_eq!(
        files::write(&path, Some("first"), "oops").unwrap_err(),
        "conflict"
    );
    assert_eq!(files::read(&path).unwrap().unwrap(), "second");
    assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    fs::write(&path, [0xff, 0xfe, 0xab]).unwrap();
    assert_eq!(files::read(&path).unwrap_err(), "not_utf8");
    let large = "x".repeat(files::MAX_BYTES + 1);
    assert_eq!(files::write(&path, None, &large).unwrap_err(), "too_large");
    fs::write(&path, large).unwrap();
    assert_eq!(files::read(&path).unwrap_err(), "too_large");
}

#[test]
fn paths_require_local_plain_files_and_directories() {
    let temp = Temp::new();
    for path in [
        "relative",
        r"\\server\dir",
        r"C:\repo\..\dir",
        r"C:\AUX",
        r"C:\nul.txt",
    ] {
        assert!(files::project_dir(path).is_err());
    }
    let target = temp.0.join("untouched");
    fs::write(&target, "untouched").unwrap();
    let alias = temp.0.join("CLAUDE.md");
    fs::hard_link(&target, &alias).unwrap();
    assert!(files::read(&alias).is_err());
    assert!(files::write(&alias, Some("untouched"), "oops").is_err());
    let link = temp.0.join("link");
    if std::os::windows::fs::symlink_dir(&temp.0, &link).is_ok() {
        assert!(files::write(&link.join("other.md"), None, "oops").is_err());
        assert!(!temp.0.join("other.md").exists());
    }
}

#[test]
fn instruction_chat_only_prepares_the_personal_directory() {
    let root = Temp::new();
    let dir = root.0.join("个人 config");
    let target = dir.join("CLAUDE.md");
    assert!(files::instruction_dir(dir.clone(), &root.0.join("CLAUDE.md")).is_err());
    assert!(!dir.exists());
    assert_eq!(files::instruction_dir(dir.clone(), &target).unwrap(), dir);
    assert!(dir.is_dir() && !target.exists());
    let original = b"\xef\xbb\xbf# Notes\r\n\r\nKeep this.\r\n";
    fs::write(&target, original).unwrap();
    assert_eq!(files::instruction_dir(dir.clone(), &target).unwrap(), dir);
    assert_eq!(fs::read(&target).unwrap(), original);
}

#[test]
fn instructions_distinguish_missing_empty_and_modified_documents() {
    let temp = Temp::new();
    let mut roots = temp.roots();
    let files = roots.list(Kind::Instructions).unwrap();
    assert_eq!(files.len(), 4);
    assert!(files.iter().all(|item| !item.exists));
    assert!(!roots.config.exists());
    for item in &files {
        assert_eq!(
            roots.load(Kind::Instructions, &item.key).unwrap_err(),
            "not_found"
        );
        roots.save(Kind::Instructions, &item.key, None, "").unwrap();
        roots
            .save(Kind::Instructions, &item.key, Some(""), &item.key)
            .unwrap();
        assert_eq!(roots.load(Kind::Instructions, &item.key).unwrap(), item.key);
    }
    let key = &files[2].key;
    let path = roots.project.as_ref().unwrap().join(".claude/CLAUDE.md");
    fs::write(&path, "\u{feff}一\r\n二\r\n").unwrap();
    assert_eq!(roots.load(Kind::Instructions, key).unwrap(), "一\n二\n");
    roots
        .save(Kind::Instructions, key, Some("一\n二\n"), "改\n好\n")
        .unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "\u{feff}改\r\n好\r\n");
    assert_eq!(
        roots
            .save(Kind::Instructions, key, Some("一\n二\n"), "oops")
            .unwrap_err(),
        "conflict"
    );
    roots.project = None;
    roots.memory = None;
    assert_eq!(roots.list(Kind::Instructions).unwrap().len(), 1);
    assert!(roots.list(Kind::Memory).unwrap().is_empty());
    assert!(roots.load(Kind::Instructions, key).is_err());
    assert!(roots
        .save(Kind::Skills, "project/demo", None, "oops")
        .is_err());
}

#[test]
fn skill_lists_return_only_a_description_and_allow_duplicate_names_in_different_scopes() {
    let temp = Temp::new();
    let roots = temp.roots();
    let content = "---\ndescription: '简述'\n---\nprivate";
    roots
        .save(Kind::Skills, "user/demo", None, content)
        .unwrap();
    roots
        .save(Kind::Skills, "project/demo", None, "private")
        .unwrap();
    let dir = roots.config.join("skills");
    fs::write(dir.join("demo/extra.md"), "private").unwrap();
    fs::create_dir(dir.join("no-file")).unwrap();
    let skills = roots.list(Kind::Skills).unwrap();
    assert_eq!(skills.len(), 2);
    assert_eq!(skills[0].description.as_deref(), Some("简述"));
    assert_eq!(skills[1].description, None);
    assert_eq!(skills[1].key, "project/demo");
    assert!(!serde_json::to_string(&skills).unwrap().contains("private"));
    assert_eq!(roots.load(Kind::Skills, "user/demo").unwrap(), content);
    assert_eq!(roots.load(Kind::Skills, "project/demo").unwrap(), "private");
}

#[test]
fn only_whitelisted_identities_can_access_files() {
    let temp = Temp::new();
    let roots = temp.roots();
    for key in [
        "user/",
        "user/../other",
        "project/../../arbitrary.md",
        "project/C:ads.md",
        r"project/..\other.md",
        "project/.hidden.md",
        "project/NUL.md",
        "local/other.md",
        "local/CLAUDE.md",
        "project/settings.json",
        "project/..",
        "user/CON",
        "user/LPT¹",
        "project/AUX.md",
        "local/SKILL.md",
    ] {
        for kind in [
            Kind::Instructions,
            Kind::Memory,
            Kind::Skills,
            Kind::Prompts,
        ] {
            assert!(roots.save(kind, key, None, "oops").is_err(), "{key}");
        }
    }
    assert!(!roots.config.exists());
    assert!(!roots.memory.unwrap().exists());
}

#[test]
fn prompt_presets_are_personal_files_and_do_not_touch_claude_md() {
    let temp = Temp::new();
    let mut roots = temp.roots();
    roots.project = None;
    let kind = Kind::Prompts;
    assert!(roots.list(kind).unwrap().is_empty());
    assert!(!roots.config.exists());
    let key = "user/代码 审查 & 样例.txt";
    roots.save(kind, key, None, "first").unwrap();
    roots
        .save(kind, key, Some("first"), "private text")
        .unwrap();
    roots.save(kind, "user/简洁.MD", None, "second").unwrap();
    let dir = roots.config.join("ccg").join("prompts");
    fs::write(dir.join("ignore.json"), "{}").unwrap();
    let items = roots.list(kind).unwrap();
    assert_eq!(items.len(), 2);
    assert!(items.iter().all(|i| i.exists && i.scope == "user"));
    assert!(!serde_json::to_string(&items)
        .unwrap()
        .contains("private text"));
    assert_eq!(roots.load(kind, key).unwrap(), "private text");
    assert!(!roots.config.join("CLAUDE.md").exists());
    for invalid in [
        "project/test.md",
        "user/../outside.txt",
        "user/secret.json",
        "user/nul.txt",
    ] {
        assert!(roots.target(kind, invalid).is_err());
    }
    fs::remove_file(dir.join("代码 审查 & 样例.txt")).unwrap();
    assert_eq!(roots.load(kind, key).unwrap_err(), "not_found");
}

#[test]
fn system_prompts_load_in_order_and_require_every_file() {
    assert_eq!(system_prompt(&[]).unwrap(), None);
    assert_eq!(
        system_prompt(&["user/../invalid.md".into()]).unwrap_err(),
        "prompt_unavailable"
    );
    let temp = Temp::new();
    let roots = temp.roots();
    let dir = roots.config.join(PROMPTS);
    fs::create_dir_all(&dir).unwrap();
    let keys = ["user/b.md".into(), "user/a.txt".into()];
    fs::write(dir.join("b.md"), "\u{feff}一\r\n二\r\n").unwrap();
    let file = dir.join("a.txt");
    assert_eq!(roots.join_prompts(&keys).unwrap_err(), "not_found");
    fs::write(&file, " \r\n").unwrap();
    assert_eq!(roots.join_prompts(&keys).unwrap_err(), "empty_prompt");
    fs::write(&file, "  indented").unwrap();
    assert_eq!(roots.join_prompts(&keys).unwrap(), "一\n二\n\n  indented");
    fs::write(&file, "x".repeat(files::MAX_BYTES - "一\n二".len())).unwrap();
    assert_eq!(roots.join_prompts(&keys).unwrap_err(), "too_large");
}

#[test]
fn imported_prompts_are_independent_nonempty_utf8_copies_without_overwrites() {
    let temp = Temp::new();
    let roots = temp.roots();
    let source = temp.0.join("Notes.TXT");
    let key = "user/Notes.TXT";
    let content = "\u{feff}一\r\n二\r\n";
    fs::write(&source, content).unwrap();
    roots.import_prompt(&source).unwrap();
    fs::write(&source, "changed").unwrap();
    assert_eq!(roots.import_prompt(&source).unwrap_err(), "conflict");
    let path = roots.target(Kind::Prompts, key).unwrap().path;
    assert_eq!(fs::read_to_string(&path).unwrap(), content);
    assert_eq!(roots.load(Kind::Prompts, key).unwrap(), "一\n二\n");
    let other = temp.0.join("Other.md");
    fs::write(&other, "\u{feff}\t\n").unwrap();
    assert_eq!(roots.import_prompt(&other).unwrap_err(), "empty_prompt");
    fs::write(&other, [0xff]).unwrap();
    assert_eq!(roots.import_prompt(&other).unwrap_err(), "not_utf8");
    assert!(roots
        .save(Kind::Prompts, "user/empty.txt", None, " ")
        .is_err());
    let alias = temp.0.join("alias.txt");
    fs::hard_link(&path, &alias).unwrap();
    assert!(roots.import_prompt(&alias).is_err());
    assert!(roots.load(Kind::Prompts, key).is_err());
    assert!(files::recycle(&path).is_err());
    assert!(path.exists());
    assert!(roots.list(Kind::Prompts).unwrap().is_empty());
}

#[test]
fn memory_lists_only_index_and_direct_topics() {
    let temp = Temp::new();
    let roots = temp.roots();
    let entries = roots.list(Kind::Memory).unwrap();
    assert_eq!(entries.len(), 1);
    assert!(!entries[0].exists);
    let topic = "project/项目反馈.md";
    roots.save(Kind::Memory, topic, None, "feedback").unwrap();
    roots.save(Kind::Memory, INDEX, None, "index").unwrap();
    let dir = roots.memory.as_ref().unwrap();
    fs::create_dir(dir.join("nested")).unwrap();
    fs::write(dir.join("nested/other.md"), "skip").unwrap();
    fs::write(dir.join("config.json"), "skip").unwrap();
    let entries = roots.list(Kind::Memory).unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].key, INDEX);
    assert!(entries[0].exists);
    assert_eq!(entries[1].key, topic);
    assert_eq!(roots.load(Kind::Memory, topic).unwrap(), "feedback");
}

#[test]
fn memory_tracks_git_root_worktrees_and_explicit_config_scopes() {
    let temp = Temp::new();
    let config = temp.0.join("profile");
    let root = temp.0.join("repo_中文😀");
    let child = root.join("sub");
    let gitdir = root.join(".git/worktrees/side");
    let side = temp.0.join("side");
    fs::create_dir_all(&gitdir).unwrap();
    fs::create_dir(&child).unwrap();
    fs::create_dir(&side).unwrap();
    let marker = side.join(".git");
    fs::write(&marker, format!("gitdir: {}\n", gitdir.display())).unwrap();
    fs::write(gitdir.join("gitdir"), format!("{}\n", marker.display())).unwrap();
    let primary = memory::resolve(&config, &root, None, None).unwrap();
    assert!(primary.to_string_lossy().ends_with(r"repo-----\memory"));
    assert_eq!(
        memory::resolve(&config, &child, None, None).unwrap(),
        primary
    );
    assert_eq!(
        memory::resolve(&config, &side, None, None).unwrap(),
        primary
    );
    assert_eq!(
        memory::resolve(&config, &child, None, Some("testing_1")).unwrap(),
        config.join("projects/testing_1/memory")
    );
    assert_eq!(
        memory::resolve(&config, &child, None, Some("..")).unwrap(),
        primary
    );
    fs::write(gitdir.join("gitdir"), "invalid").unwrap();
    assert!(memory::resolve(&config, &side, None, None).is_err());
    assert!(!config.exists());
}

#[test]
fn only_user_settings_may_redirect_memory() {
    let temp = Temp::new();
    let roots = temp.roots();
    let project = roots.project.unwrap();
    fs::create_dir(&roots.config).unwrap();
    let config = roots.config.join("settings.json");
    fs::write(
        &config,
        r#"{"autoMemoryDirectory":"~/my-memory","env":{"hidden":"private"}}"#,
    )
    .unwrap();
    let resolve = || memory::resolve(&roots.config, &project, Some(&temp.0), None);
    assert_eq!(resolve().unwrap(), temp.0.join("my-memory"));
    fs::create_dir(project.join(".claude")).unwrap();
    let local = project.join(".claude/settings.local.json");
    fs::write(&local, r#"{"autoMemoryDirectory":"C:/outside"}"#).unwrap();
    assert_eq!(resolve().unwrap_err(), "custom_memory");
    fs::write(&local, "invalid").unwrap();
    assert_eq!(resolve().unwrap_err(), "invalid_settings");
    fs::remove_file(&local).unwrap();
    fs::write(&config, r#"{"autoMemoryDirectory":"relative/path"}"#).unwrap();
    assert_eq!(resolve().unwrap_err(), "custom_memory");
    assert!(!temp.0.join("my-memory").exists());
}

#[test]
fn long_paths_require_a_unique_matching_local_transcript() {
    let temp = Temp::new();
    let config = temp.0.join("profile");
    let repo = temp.0.join("long".repeat(46));
    fs::create_dir_all(repo.join(".git")).unwrap();
    let resolve = || memory::resolve(&config, &repo, None, None);
    assert_eq!(resolve().unwrap_err(), "memory_unavailable");
    let prefix: String = repo
        .to_str()
        .unwrap()
        .encode_utf16()
        .take(200)
        .map(|unit| {
            if unit < 128 && (unit as u8).is_ascii_alphanumeric() {
                char::from(unit as u8)
            } else {
                '-'
            }
        })
        .collect();
    let create = |hash: &str, cwd: &std::path::Path| {
        let dir = config.join("projects").join(format!("{prefix}-{hash}"));
        fs::create_dir_all(&dir).unwrap();
        let session = dir.join("12345678-1234-1234-1234-123456789abc.jsonl");
        fs::write(session, serde_json::json!({"cwd": cwd}).to_string()).unwrap();
        dir
    };
    create("other", &temp.0);
    assert_eq!(resolve().unwrap_err(), "memory_unavailable");
    let existing = create("mine", &repo);
    assert_eq!(resolve().unwrap(), existing.join("memory"));
    let index = existing.join("memory/MEMORY.md");
    files::write(&index, None, "index").unwrap();
    files::write(&index, Some("index"), "updated").unwrap();
    assert_eq!(files::read(&index).unwrap().unwrap(), "updated");
    create("duplicate", &repo);
    assert_eq!(resolve().unwrap_err(), "memory_unavailable");
}
