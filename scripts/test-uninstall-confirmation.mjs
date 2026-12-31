import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

// Run the real handler without importing Electron or starting any processes.
const file = ts.createSourceFile(
  "main.ts",
  fs.readFileSync(new URL("../src/main/main.ts", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
);
const handler = file.statements.find(
  (node) =>
    ts.isFunctionDeclaration(node) &&
    node.name?.text === "handleUninstallRequest",
);
assert.ok(handler);
const script = new vm.Script(
  ts.transpileModule(handler.getText(file), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText + "\nhandleUninstallRequest();",
);

async function exercise(manager, platform, first, second, expected) {
  const events = [];
  const record = (name) => () => events.push(name);
  let finish;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  let dialogs = 0;
  const request = script.runInNewContext({
    APP_DISPLAY_NAME: "Test",
    FLATPAK_APP_ID: "org.example.Test",
    process: { env: {}, platform },
    dialog: {
      showMessageBox(options) {
        assert.equal(options.cancelId, 1);
        if (++dialogs === 1) return { response: first };
        assert.notEqual(second, undefined, "unexpected confirmation dialog");
        assert.equal(dialogs, 2);
        assert.equal(options.defaultId, 1);
        return pending;
      },
    },
    detectPackageManagerFromCache: () => {
      events.push("detect");
      return manager ? { name: manager } : null;
    },
    removeFromDockAndTaskbar: record("unpin"),
    uninstallTargets: () => {
      events.push("targets");
      return [{ path: "fixture" }];
    },
    scheduleExternalCleanup(paths) {
      assert.deepEqual(Array.from(paths), ["fixture"]);
      events.push("cleanup");
    },
    spawn() {
      events.push("spawn");
      return { unref() {} };
    },
    scheduleSnapUninstall: record("snap"),
    scheduleAppImageUninstall: record("appimage"),
    scheduleMacAppTrash: record("trash"),
    scheduleWindowsUninstaller: record("windows"),
    runPackageManagerUninstall: record("package"),
    mainWindow: { minimize: record("minimize") },
    setTimeout: record("timer"),
    app: { quit: record("quit") },
  });
  if (second !== undefined) {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(dialogs, 2);
    assert.deepEqual(events, ["detect"], "no cleanup while the dialog is open");
    finish({ response: second });
  }
  await request;
  assert.equal(dialogs, second === undefined ? 1 : 2);
  assert.deepEqual(events, expected);
}

const cleanup = ["detect", "unpin", "targets", "cleanup"];
await exercise("Flatpak", "linux", 1, undefined, []);
await exercise("Flatpak", "linux", 0, 1, ["detect"]);
await exercise("Flatpak", "linux", 0, -1, ["detect"]);
await exercise("Flatpak", "linux", 0, 0, [...cleanup, "spawn", "quit"]);
for (const [manager, platform, actions] of [
  ["Snap", "linux", ["snap", "quit"]],
  ["AppImage", "linux", ["appimage", "quit"]],
  ["deb", "linux", ["minimize", "package", "timer"]],
  ["rpm", "linux", ["minimize", "package", "timer"]],
  [null, "darwin", ["trash", "quit"]],
  [null, "win32", ["windows", "quit"]],
]) {
  await exercise(manager, platform, 1, undefined, []);
  await exercise(manager, platform, 0, undefined, [...cleanup, ...actions]);
}
console.log("16 uninstall confirmation cases passed");
