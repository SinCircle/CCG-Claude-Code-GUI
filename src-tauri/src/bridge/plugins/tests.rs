use super::*;
use std::fs;

fn req(value: Value) -> Request {
    serde_json::from_value(value).unwrap()
}

#[test]
fn restricts_operations_and_preserves_saved_data() {
    for bad in [
        "-a",
        "--all@source",
        "demo@-x",
        "foo@x --yes",
        "demo@../source",
        "foo@x@user",
        "a\nb@x",
    ] {
        let r = req(json!({"action":"disable", "target":bad, "scope":"user"}));
        assert!(r.args(true).is_err());
    }
    for bad in [
        "--help",
        "-u/repo",
        "https://user:pass@example.org/repo",
        "javascript:x",
        "owner/../bad",
    ] {
        assert!(!market_source(bad));
    }
    let r = req(json!({"action":"uninstall","target":"foo@team", "scope":"project"}));
    assert!(r.args(false).is_err());
    assert_eq!(
        r.args(true).unwrap(),
        [
            "plugin",
            "uninstall",
            "foo@team",
            "--scope",
            "project",
            "--keep-data",
            "--json"
        ]
    );
    assert!(req(json!({"action":"removeMarket","target":"team"}))
        .args(true)
        .is_err());
    assert!(
        req(json!({"action":"uninstall","target":"a@builtin","scope":"user"}))
            .args(true)
            .is_err()
    );
    assert!(serde_json::from_value::<Request>(
        json!({"action":"install","target":"a@b","yes":true})
    )
    .is_err());
}

#[test]
fn filters_other_workspaces_and_restricts_catalog_fields() {
    let data = json!([
      {"id":"tools@demo", "scope":"user", "enabled":true, "installPath":null},
      {"id":"tools@demo", "scope":"local", "projectPath":"c:/work/one/", "enabled":false},
      {"id":"other@demo", "scope":"project", "projectPath":"C:/work/other"},
      {"id":"agent@builtin", "scope":"user", "displayName":"Agent", "enabled":false}
    ]);
    let list = project_result(Action::List, data.clone(), r"C:\Work\One").unwrap();
    assert_eq!(list.as_array().unwrap().len(), 3);
    assert_eq!(list[1]["scope"], "local");
    assert_eq!(
        project_result(Action::List, data, "")
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let catalog=project_result(Action::Catalog,json!({"available":[
        {"pluginId":"safe@demo","source":{"url":"https://example.org/repo?token=hidden","headers":"hidden"}},
        {"pluginId":"private@demo","source":{"url":"https://hidden@example.org/a"}}
    ]}),"").unwrap();
    assert_eq!(catalog[0]["source"], "https://example.org/repo");
    assert!(!catalog.to_string().contains("hidden"));
}

#[test]
fn hook_sources_include_declared_configs_but_never_leave_the_plugin() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("plugin");
    fs::create_dir_all(dir.join("hooks")).unwrap();
    fs::write(
        dir.join("hooks/hooks.json"),
        r#"{"modules":["register.js"]}"#,
    )
    .unwrap();
    fs::write(
        dir.join("custom.json"),
        r#"{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo test"}]}]}}"#,
    )
    .unwrap();
    fs::write(
        tmp.path().join("outside.json"),
        r#"{"modules":["private.js"]}"#,
    )
    .unwrap();
    let extra = json!(["./hooks/hooks.json","./custom.json","../outside.json",tmp.path().join("outside.json"),{"hooks":{"SessionStart":[]}}]);
    let sources = hook_sources(&dir, Some(&extra));
    assert_eq!(sources.len(), 3);
    assert_eq!(sources[0]["modules"], json!(["register.js"]));
    assert_eq!(
        sources[1]["hooks"]["Stop"][0]["hooks"][0]["command"],
        "echo test"
    );
    assert_eq!(sources[2]["file"], ".claude-plugin/plugin.json");
    let catalog = json!([{"id":"mine@team","scope":"project","projectPath":"D:/work","installPath":dir,"enabled":false}]);
    let read = project_result(Action::HookSources, catalog.clone(), "D:/work").unwrap();
    assert_eq!(read[0]["enabled"], false);
    assert_eq!(
        project_result(Action::HookSources, catalog, "D:/other").unwrap(),
        json!([])
    );
}

#[test]
fn reads_only_applicable_marketplace_declarations_and_respects_managed_scopes() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join(".claude");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        root.path().join("settings.json"),
        r#"{"extraKnownMarketplaces":{"shared":{},"mine":{}}}"#,
    )
    .unwrap();
    fs::write(
        dir.join("settings.json"),
        r#"{"extraKnownMarketplaces":{"shared":{},"team":{}}}"#,
    )
    .unwrap();
    fs::write(
        dir.join("settings.local.json"),
        r#"{"extraKnownMarketplaces":{"shared":{}}}"#,
    )
    .unwrap();
    let mut list = json!([{"name":"shared"},{"name":"mine"},{"name":"team"},{"name":"mine","scope":"managed"},{"name":"external"}]);
    let mut landing = list.clone();
    market_scopes(&mut list, Some(root.path()), root.path().to_str().unwrap());
    assert_eq!(list[0]["scope"], "local");
    assert_eq!(list[1]["scope"], "user");
    assert_eq!(list[2]["scope"], "project");
    assert_eq!(list[3]["scope"], "managed");
    assert!(list[4]["scope"].is_null());
    market_scopes(&mut landing, Some(root.path()), "");
    assert_eq!(landing[0]["scope"], "user");
    assert!(landing[2]["scope"].is_null());
}

#[test]
fn handles_progress_and_keeps_command_approval_with_the_cli() {
    let r = parse(
        b"Syncing\n{\"outcome\":\"ok\",\"marketplace\":\"example\"}\r\n",
        b"",
        true,
    )
    .unwrap();
    assert_eq!(r["marketplace"], "example");
    assert_eq!(
        parse(
            br#"{"outcome":"failed","shownCommand":{"sha256":"abc"}}"#,
            b"",
            false
        )
        .unwrap_err(),
        "command_required"
    );
    assert_eq!(
        parse(b"", b"unknown option --json", false).unwrap_err(),
        "unsupported"
    );
    assert_eq!(
        parse(br#"{"outcome":"failed","message":"read-only"}"#, b"", false).unwrap_err(),
        "read-only"
    );
}

#[test]
#[ignore = "requires a native Claude Code installation, uses only a temporary local marketplace"]
fn native_mod_lifecycle() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let project = root.join("test project");
    let market = root.join("test market");
    let plugin = market.join("plugins").join("first-mod");
    fs::create_dir_all(&project).unwrap();
    fs::create_dir_all(market.join(".claude-plugin")).unwrap();
    fs::create_dir_all(plugin.join(".claude-plugin")).unwrap();
    fs::create_dir_all(plugin.join("hooks")).unwrap();
    fs::write(market.join(".claude-plugin/marketplace.json"),r#"{"name":"ccg-local-test","owner":{"name":"Test"},"plugins":[{"name":"first-mod","source":"./plugins/first-mod","description":"Local test","version":"1.0.0"}]}"#).unwrap();
    fs::write(
        plugin.join(".claude-plugin/plugin.json"),
        r#"{"name":"first-mod","version":"1.0.0","description":"Local test"}"#,
    )
    .unwrap();
    fs::write(
        plugin.join("hooks/hooks.json"),
        r#"{"modules":["./register.js"]}"#,
    )
    .unwrap();
    fs::write(
        plugin.join("hooks/register.js"),
        "export default function register() {}",
    )
    .unwrap();
    let call = |value| {
        let request = req(value);
        let mut cmd = Command::new(claude_path().unwrap());
        cmd.current_dir(&project).env_clear();
        for key in [
            "PATH",
            "PATHEXT",
            "SystemRoot",
            "WINDIR",
            "COMSPEC",
            "PROGRAMFILES",
            "ProgramData",
            "USERNAME",
            "USERDOMAIN",
            "SYSTEMDRIVE",
            "OS",
            "PROCESSOR_ARCHITECTURE",
        ] {
            if let Some(value) = std::env::var_os(key) {
                cmd.env(key, value);
            }
        }
        for key in [
            "USERPROFILE",
            "HOME",
            "APPDATA",
            "LOCALAPPDATA",
            "TEMP",
            "TMP",
        ] {
            cmd.env(key, root);
        }
        cmd.env("CLAUDE_CONFIG_DIR", root.join(".claude"))
            .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
        let result = run(&mut cmd, &request, true).unwrap();
        project_result(request.action, result, project.to_str().unwrap()).unwrap()
    };
    let id = "first-mod@ccg-local-test";
    let action = |verb: &str| call(json!({"action":verb,"target":id,"scope":"local"}));
    let list = || {
        call(json!({"action":"list"}))
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == id)
            .cloned()
    };
    call(json!({"action":"addMarket","target":market,"scope":"user"}));
    assert_eq!(
        call(json!({"action":"markets"}))[0]["name"],
        "ccg-local-test"
    );
    action("install");
    let installed = list().unwrap();
    assert_eq!(installed["scope"], "local");
    assert_eq!(installed["isMod"], true);
    let sources = call(json!({"action": "hookSources"}));
    let mod_source = sources
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == id)
        .unwrap();
    assert_eq!(mod_source["sources"][0]["modules"][0], "./register.js");
    assert_eq!(installed["description"], "Local test");
    action("disable");
    assert_eq!(list().unwrap()["enabled"], false);
    action("enable");
    assert_eq!(list().unwrap()["enabled"], true);
    action("update");
    action("uninstall");
    assert!(list().is_none());
    call(json!({"action":"updateMarket","target":"ccg-local-test"}));
    call(json!({"action":"removeMarket","target":"ccg-local-test","scope":"user"}));
    assert_eq!(call(json!({"action":"markets"})), json!([]));
}
