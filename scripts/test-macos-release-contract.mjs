import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import yaml from "js-yaml";
import {
  normalizeFingerprint,
  parseCodesignMetadata,
  resolvePriorSigningFingerprints,
  resolveMacReleaseContract,
  validateDistributableNotarizationRecord,
  validateNotarizationRecord,
  validateSignatureMetadata,
} from "./macos-release-contract.mjs";
import {
  assembleMacRelease,
  mergeMacUpdateMetadata,
} from "./assemble-macos-release.mjs";
import { assembleWindowsRelease } from "./assemble-windows-release.mjs";
import { mergeReleaseVariants } from "./merge-release-variants.mjs";
import {
  assemblePublicRelease,
  expectedPublicReleaseContract,
} from "./assemble-public-release.mjs";
import {
  compareReleaseTags,
  legacyMetadataNames,
  resolveLegacyBridgeChannels,
  writeLegacyBridgePolicy,
} from "./legacy-updater-bridge.mjs";
import {
  compareVersions,
  parseExecutableProcesses,
  resolveNativeMacArchitecture,
  resolveLegacyUpdaterBaseline,
  validateChecksumEntry,
  writeMacUpdaterTestMetadata,
} from "./test-macos-updater-e2e.mjs";
import {
  compareMacosVersions,
  createMacLaunchEnvironment,
  parseMachOMinimumVersions,
  validateBlockmap,
  validateZipEntries,
} from "./verify-macos-package.mjs";

const repositoryRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const { mergeEnvironment } = require("./test-nonmac-update.cjs");
const { resolveNonMacUpdaterPredecessor } = require("../release-contract.cjs");

assert.deepEqual(
  mergeEnvironment(
    {
      AppData: "old-roaming",
      LOCALAPPDATA: "old-local",
      Path: "system-path",
    },
    {
      APPDATA: "isolated-roaming",
      LocalAppData: "isolated-local",
    },
    true,
  ),
  {
    APPDATA: "isolated-roaming",
    LocalAppData: "isolated-local",
    Path: "system-path",
  },
  "Windows launch environments must replace mixed-case profile keys",
);

function loadBuilderConfig(environment, args = [], version = "1.4.0") {
  const configPath = join(repositoryRoot, "electron-builder.config.js");
  const packageJsonPath = join(repositoryRoot, "package.json");
  const packageJson = require(packageJsonPath);
  const previousVersion = packageJson.version;
  const previousArgv = process.argv;
  const names = [
    "CSC_NAME",
    "FORCE_BETA_BUILD",
    "MESSENGER_REQUIRE_RELEASE_SIGNING",
  ];
  const previous = Object.fromEntries(
    names.map((name) => [name, process.env[name]]),
  );
  try {
    packageJson.version = version;
    process.argv = [previousArgv[0], previousArgv[1], ...args];
    for (const name of names) {
      if (environment[name] == null) delete process.env[name];
      else process.env[name] = environment[name];
    }
    delete require.cache[require.resolve(configPath)];
    return require(configPath);
  } finally {
    packageJson.version = previousVersion;
    process.argv = previousArgv;
    delete require.cache[require.resolve(configPath)];
    for (const [name, value] of Object.entries(previous)) {
      if (value == null) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

async function testLinuxWrapperSymlinkBoundary() {
  if (process.platform !== "linux") return;

  const root = mkdtempSync(join(tmpdir(), "messenger-linux-wrapper-"));
  const appOutDir = join(root, "opt", "Messenger Beta");
  const binDirectory = join(root, "usr", "bin");
  const executableName = "facebook-messenger-desktop-beta";
  mkdirSync(appOutDir, { recursive: true });
  mkdirSync(binDirectory, { recursive: true });
  writeFileSync(
    join(appOutDir, executableName),
    "#!/bin/sh\nprintf 'started:%s\\n' \"$*\"\n",
    { mode: 0o755 },
  );

  try {
    const afterPack = require(join(repositoryRoot, "scripts", "after-pack.js"));
    await afterPack.default({
      appOutDir,
      electronPlatformName: "linux",
      packager: { executableName },
    });
    const installedLauncher = join(binDirectory, executableName);
    symlinkSync(join(appOutDir, executableName), installedLauncher);
    const result = spawnSync(installedLauncher, [], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "started:--no-sandbox");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function testContracts() {
  assert.equal(resolveNonMacUpdaterPredecessor("1.4.1-beta.1"), "1.4.0");
  assert.equal(
    resolveNonMacUpdaterPredecessor("1.4.1-beta.2"),
    "1.4.1-beta.1",
  );
  assert.equal(resolveNonMacUpdaterPredecessor("1.4.1"), "1.4.0");
  assert.equal(resolveNonMacUpdaterPredecessor("1.4.2"), "1.4.0");
  assert.equal(resolveNonMacUpdaterPredecessor("1.5.0-beta.1"), "1.4.2");
  // The version being prepared must resolve, so a first beta without a
  // declared predecessor fails here instead of in the release workflow.
  const packageVersion = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ).version;
  assert.doesNotThrow(
    () => resolveNonMacUpdaterPredecessor(packageVersion),
    `package.json version ${packageVersion} needs an updater predecessor in release-contract.cjs`,
  );
  assert.throws(
    () => resolveNonMacUpdaterPredecessor("1.6.0-beta.1"),
    /explicit predecessor/,
  );
  assert.deepEqual(resolveMacReleaseContract("stable", "arm64"), {
    appName: "Messenger.app",
    arch: "arm64",
    artifactName: "Messenger-macos-arm64.zip",
    blockmapName: "Messenger-macos-arm64.zip.blockmap",
    bundleId: "com.facebook.messenger.desktop",
    channel: "stable",
    executableName: "Messenger",
    metadataName: "latest-mac.yml",
    notarizationName: "notarization-stable-macos-arm64.json",
    distributableNotarizationName:
      "notarization-distributable-stable-macos-arm64.json",
    packageName: "facebook-messenger-desktop",
    productName: "Messenger",
    updaterChannel: "latest",
  });
  assert.equal(
    resolveMacReleaseContract("beta", "x64").artifactName,
    "Messenger-Beta-macos-x64.zip",
  );
  assert.equal(
    resolveMacReleaseContract("beta", "x64").bundleId,
    "com.facebook.messenger.desktop.beta",
  );
  assert.throws(
    () => resolveMacReleaseContract("preview", "arm64"),
    /stable or beta/,
  );
  assert.throws(
    () => resolveMacReleaseContract("stable", "universal"),
    /arm64 or x64/,
  );
}

function testUpdaterHarnessMetadata() {
  const root = mkdtempSync(join(tmpdir(), "messenger-mac-updater-metadata-"));
  const artifactPath = join(root, "Messenger-Beta-macos-arm64.zip");
  writeFileSync(artifactPath, "candidate");
  try {
    writeMacUpdaterTestMetadata(
      root,
      resolveMacReleaseContract("beta", "arm64"),
      "1.4.0",
      artifactPath,
    );
    assert(
      existsSync(join(root, "latest-mac.yml")),
      "Channel-specific macOS feeds must expose electron-updater's latest-mac.yml filename",
    );
    assert(
      !existsSync(join(root, "beta-mac.yml")),
      "The loopback updater feed must match the published feed layout, not release-asset metadata names",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function testSigningValidation() {
  const fingerprint = "ab".repeat(32);
  assert.equal(
    normalizeFingerprint(fingerprint.match(/.{2}/g).join(":")),
    fingerprint.toUpperCase(),
  );
  assert.throws(() => normalizeFingerprint("abcd"), /SHA-256/);
  const priorFingerprint = "cd".repeat(32);
  assert.deepEqual(
    resolvePriorSigningFingerprints(fingerprint, priorFingerprint),
    [fingerprint.toUpperCase(), priorFingerprint.toUpperCase()],
  );
  assert.deepEqual(resolvePriorSigningFingerprints(fingerprint, fingerprint), [
    fingerprint.toUpperCase(),
  ]);
  const metadata = parseCodesignMetadata(
    [
      "Identifier=com.facebook.messenger.desktop",
      "CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+1 location=embedded",
      "Authority=Developer ID Application: Example (TEAM123456)",
      "Authority=Developer ID Certification Authority",
      "TeamIdentifier=TEAM123456",
      "Timestamp=22 Jul 2026 at 10:00:00",
      "CDHash=abcdef",
    ].join("\n"),
  );
  assert.doesNotThrow(() =>
    validateSignatureMetadata(
      metadata,
      {
        identity: "Developer ID Application: Example (TEAM123456)",
        teamId: "TEAM123456",
      },
      "Messenger.app",
    ),
  );
  assert.throws(
    () =>
      validateSignatureMetadata(
        metadata,
        {
          identity: "Developer ID Application: Other (TEAM123456)",
          teamId: "TEAM123456",
        },
        "Messenger.app",
      ),
    /signer/,
  );
  assert.doesNotThrow(() =>
    validateNotarizationRecord({
      submission: { id: "submission-id", status: "Accepted" },
      log: { jobId: "submission-id", status: "Accepted", issues: [] },
    }),
  );
  assert.throws(
    () =>
      validateNotarizationRecord({
        submission: { id: "submission-id", status: "Accepted" },
        log: { jobId: "different-id", status: "Accepted", issues: [] },
      }),
    /job ID/,
  );
  assert.doesNotThrow(() =>
    validateDistributableNotarizationRecord(
      {
        artifact: { name: "Messenger.zip", sha256: fingerprint, size: 42 },
        submission: { id: "distributable-id", status: "Accepted" },
        log: {
          archiveFilename: "Messenger.zip",
          jobId: "distributable-id",
          sha256: fingerprint,
          status: "Accepted",
          issues: [],
        },
      },
      { artifactName: "Messenger.zip", sha256: fingerprint, size: 42 },
    ),
  );
  assert.throws(
    () =>
      validateDistributableNotarizationRecord(
        {
          artifact: { name: "Messenger.zip", sha256: fingerprint, size: 42 },
          submission: { id: "distributable-id", status: "Accepted" },
          log: {
            archiveFilename: "Messenger.zip",
            jobId: "distributable-id",
            sha256: "cd".repeat(32),
            status: "Accepted",
            issues: [],
          },
        },
        { artifactName: "Messenger.zip", sha256: fingerprint, size: 42 },
      ),
    /Apple notarization log/,
  );
}

function testLegacyUpdaterBaselines() {
  const baseline = resolveLegacyUpdaterBaseline("stable", "arm64", "v1.3.0", {
    name: "Messenger-macos-arm64.zip",
    digest:
      "sha256:8fe5bb11350e0153d875fb3b7d9e5a92e507cbfc4e69bbe67141179cc696836a",
  });
  assert.equal(baseline?.tag, "v1.3.0");
  assert.equal(
    resolveLegacyUpdaterBaseline("stable", "arm64", "v1.2.9", {
      name: "Messenger-macos-arm64.zip",
      digest: baseline ? `sha256:${baseline.sha256}` : "",
    }),
    null,
  );
  assert.throws(
    () =>
      resolveLegacyUpdaterBaseline("stable", "arm64", "v1.3.0", {
        name: "Messenger-macos-arm64.zip",
        digest: `sha256:${"00".repeat(32)}`,
      }),
    /source-pinned legacy baseline/,
  );
}

function testArchiveValidation() {
  const contract = resolveMacReleaseContract("stable", "arm64");
  assert.doesNotThrow(() =>
    validateZipEntries(
      [
        "Messenger.app/",
        "Messenger.app/Contents/",
        "Messenger.app/Contents/MacOS/",
        "Messenger.app/Contents/MacOS/Messenger",
      ].join("\n"),
      contract,
    ),
  );
  assert.throws(
    () => validateZipEntries("Messenger.app/../escape", contract),
    /traversal/,
  );
  assert.doesNotThrow(() =>
    validateBlockmap(
      {
        version: "2",
        files: [{ sizes: [4, 6], checksums: ["a", "b"] }],
      },
      10,
      "fixture.blockmap",
    ),
  );
  assert.throws(
    () =>
      validateBlockmap(
        {
          version: "2",
          files: [{ sizes: [4], checksums: ["a"] }],
        },
        10,
        "fixture.blockmap",
      ),
    /represents/,
  );
}

function testLaunchEnvironmentAllowlist() {
  const environment = createMacLaunchEnvironment(
    "/isolated/home",
    "/isolated/tmp",
  );
  assert.deepEqual(Object.keys(environment).sort(), [
    "HOME",
    "LANG",
    "LC_ALL",
    "MESSENGER_TEST_SKIP_STARTUP_PERMISSIONS",
    "PATH",
    "SKIP_SINGLE_INSTANCE_LOCK",
    "TMPDIR",
  ]);
  assert.equal(environment.HOME, "/isolated/home");
  assert.equal(environment.TMPDIR, "/isolated/tmp");
  assert.equal(environment.PATH, "/usr/bin:/bin:/usr/sbin:/sbin");
}

function testMetadataMerge() {
  const x64 = {
    arch: "x64",
    version: "1.2.3",
    size: 20,
    sha512: "x64-sha",
    metadata: {
      version: "1.2.3",
      files: [{ url: "Messenger-macos-x64.zip", size: 20, sha512: "x64-sha" }],
      releaseDate: "2026-07-22T10:00:00Z",
    },
  };
  const arm64 = {
    arch: "arm64",
    version: "1.2.3",
    size: 10,
    sha512: "arm-sha",
    metadata: {
      version: "1.2.3",
      files: [
        { url: "Messenger-macos-arm64.zip", size: 10, sha512: "arm-sha" },
      ],
      releaseDate: "2026-07-22T10:01:00Z",
    },
  };
  const merged = mergeMacUpdateMetadata([arm64, x64], "stable");
  assert.deepEqual(
    merged.files.map((file) => file.url),
    ["Messenger-macos-x64.zip", "Messenger-macos-arm64.zip"],
  );
  assert.equal(merged.path, "Messenger-macos-x64.zip");
  assert.equal(merged.sha512, "x64-sha");
  assert.equal(merged.releaseDate, "2026-07-22T10:01:00Z");
  assert.throws(
    () => mergeMacUpdateMetadata([arm64], "stable"),
    /Exactly one x64 and one arm64/,
  );
}

function testMetadataAssembly() {
  const temporaryDirectory = mkdtempSync(
    join(tmpdir(), "messenger-assemble-test-"),
  );
  const inputDirectory = join(temporaryDirectory, "input");
  const outputDirectory = join(temporaryDirectory, "output");
  const version = JSON.parse(
    readFileSync(join(repositoryRoot, "package.json"), "utf8"),
  ).version;
  try {
    for (const arch of ["arm64", "x64"]) {
      const contract = resolveMacReleaseContract("beta", arch);
      const sourceDirectory = join(inputDirectory, `macos-input-${arch}`);
      mkdirSync(sourceDirectory, { recursive: true });
      const artifact = Buffer.from(`signed-${arch}-fixture`);
      const sha256 = createHash("sha256").update(artifact).digest("hex");
      const sha512 = createHash("sha512").update(artifact).digest("base64");
      writeFileSync(join(sourceDirectory, contract.artifactName), artifact);
      writeFileSync(
        join(sourceDirectory, contract.blockmapName),
        "fixture-blockmap",
      );
      writeFileSync(
        join(sourceDirectory, `${contract.artifactName}.sha256`),
        `${sha256}  ${contract.artifactName}\n`,
      );
      writeFileSync(
        join(sourceDirectory, contract.notarizationName),
        JSON.stringify({
          submission: { id: `fixture-${arch}`, status: "Accepted" },
          log: { jobId: `fixture-${arch}`, status: "Accepted", issues: [] },
        }),
      );
      writeFileSync(
        join(sourceDirectory, contract.distributableNotarizationName),
        JSON.stringify({
          artifact: {
            name: contract.artifactName,
            sha256,
            size: artifact.length,
          },
          submission: {
            id: `distributable-fixture-${arch}`,
            status: "Accepted",
          },
          log: {
            archiveFilename: contract.artifactName,
            jobId: `distributable-fixture-${arch}`,
            sha256,
            status: "Accepted",
            issues: [],
          },
        }),
      );
      writeFileSync(
        join(sourceDirectory, contract.metadataName),
        yaml.dump({
          version,
          files: [
            { url: contract.artifactName, sha512, size: artifact.length },
          ],
          path: contract.artifactName,
          sha512,
          releaseDate:
            arch === "x64" ? "2026-07-22T10:00:00Z" : "2026-07-22T10:01:00Z",
        }),
      );
    }
    assembleMacRelease({
      inputDirectory,
      outputDirectory,
      releaseChannel: "beta",
    });
    const metadata = yaml.load(
      readFileSync(join(outputDirectory, "beta-mac.yml"), "utf8"),
    );
    assert.deepEqual(
      metadata.files.map((file) => file.url),
      ["Messenger-Beta-macos-x64.zip", "Messenger-Beta-macos-arm64.zip"],
    );
    assert.equal(metadata.path, "Messenger-Beta-macos-x64.zip");
    assert.match(
      readFileSync(join(outputDirectory, "SHA256SUMS-macos.txt"), "utf8"),
      /Messenger-Beta-macos-arm64\.zip/,
    );
    const arm64Contract = resolveMacReleaseContract("beta", "arm64");
    rmSync(
      join(
        inputDirectory,
        "macos-input-arm64",
        arm64Contract.distributableNotarizationName,
      ),
    );
    assert.throws(
      () =>
        assembleMacRelease({
          inputDirectory,
          outputDirectory,
          releaseChannel: "beta",
        }),
      /Missing macOS input.*notarization-distributable-beta-macos-arm64/,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function testWindowsInstallerAssembly() {
  const temporaryDirectory = mkdtempSync(
    join(tmpdir(), "messenger-windows-assemble-test-"),
  );
  try {
    const inputDirectory = join(temporaryDirectory, "input");
    const outputDirectory = join(temporaryDirectory, "output");
    for (const arch of ["x64", "arm64"]) {
      const directory = join(inputDirectory, `windows-input-${arch}`);
      mkdirSync(directory, { recursive: true });
      const artifactName = `Messenger-Beta-windows-${arch}-setup.exe`;
      writeFileSync(join(directory, artifactName), `unsigned-${arch}`);
      // The build job also uploads the unpacked app archive for the
      // updater gate; it is internal and must not be published.
      writeFileSync(join(directory, "updater-app.asar"), `asar-${arch}`);
    }
    assembleWindowsRelease({
      inputDirectory,
      outputDirectory,
      releaseChannel: "beta",
    });
    assert.deepEqual(
      readdirSync(outputDirectory).sort(),
      [
        "Messenger-Beta-windows-x64-setup.exe",
        "Messenger-Beta-windows-arm64-setup.exe",
      ].sort(),
    );
    rmSync(join(inputDirectory, "windows-input-arm64", "updater-app.asar"));
    assert.throws(
      () =>
        assembleWindowsRelease({
          inputDirectory,
          outputDirectory,
          releaseChannel: "beta",
        }),
      /do not exactly match/,
    );
    writeFileSync(
      join(inputDirectory, "windows-input-arm64", "updater-app.asar"),
      "asar-arm64",
    );
    writeFileSync(
      join(inputDirectory, "windows-input-x64", "unexpected.exe"),
      "bad",
    );
    assert.throws(
      () =>
        assembleWindowsRelease({
          inputDirectory,
          outputDirectory,
          releaseChannel: "beta",
        }),
      /do not exactly match/,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function testReleaseVariantMerge() {
  const temporaryDirectory = mkdtempSync(
    join(tmpdir(), "messenger-variant-merge-test-"),
  );
  try {
    const inputDirectory = join(temporaryDirectory, "input");
    const outputDirectory = join(temporaryDirectory, "output");
    const write = (variant, name, content = name) => {
      const directory = join(inputDirectory, `windows-input-x64-${variant}`);
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, name), content);
    };
    const merge = (releaseChannel) =>
      mergeReleaseVariants({
        inputDirectory,
        outputDirectory,
        prefix: "windows-input",
        arch: "x64",
        releaseChannel,
      });
    write("stable", "Messenger-windows-x64-setup.exe");
    write("stable", "updater-app.asar");
    write("beta", "Messenger-Beta-windows-x64-setup.exe");
    // Another architecture's variants are left for its own merge.
    mkdirSync(join(inputDirectory, "windows-input-arm64-stable"));

    merge("stable");
    assert.deepEqual(readdirSync(outputDirectory).sort(), [
      "Messenger-Beta-windows-x64-setup.exe",
      "Messenger-windows-x64-setup.exe",
      "updater-app.asar",
    ]);

    // A beta release builds only the beta variant.
    assert.throws(() => merge("beta"), /do not exactly match/);
    rmSync(join(inputDirectory, "windows-input-x64-stable"), {
      recursive: true,
    });
    merge("beta");
    assert.deepEqual(readdirSync(outputDirectory), [
      "Messenger-Beta-windows-x64-setup.exe",
    ]);

    // A stable release must not publish with a variant missing.
    assert.throws(() => merge("stable"), /do not exactly match/);

    // One variant must never overwrite another's file.
    write("stable", "Messenger-windows-x64-setup.exe");
    write("stable", "Messenger-Beta-windows-x64-setup.exe", "stable copy");
    assert.throws(() => merge("stable"), /collide on Messenger-Beta-windows-x64-setup\.exe/);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function testPublicReleaseAssembly() {
  const temporaryDirectory = mkdtempSync(
    join(tmpdir(), "messenger-public-assemble-test-"),
  );
  try {
    const inputDirectory = join(temporaryDirectory, "input");
    const outputDirectory = join(temporaryDirectory, "output");
    const contract = expectedPublicReleaseContract("beta");
    for (const [artifactName, entry] of Object.entries(contract)) {
      const directory = join(inputDirectory, artifactName);
      mkdirSync(directory, { recursive: true });
      for (const name of entry.source)
        writeFileSync(join(directory, name), `${artifactName}/${name}`);
    }
    const output = assemblePublicRelease({
      inputDirectory,
      outputDirectory,
      releaseChannel: "beta",
    });
    const expected = Object.values(contract)
      .flatMap((entry) => entry.publish)
      .sort();
    assert.deepEqual(output, expected);
    assert.equal(output.includes("SHA256SUMS-macos.txt"), false);
    assert.equal(
      output.some((name) => name.startsWith("notarization-")),
      false,
    );
    const stableInput = join(temporaryDirectory, "stable-input");
    const stableOutput = join(temporaryDirectory, "stable-output");
    const stableContract = expectedPublicReleaseContract("stable");
    for (const [artifactName, entry] of Object.entries(stableContract)) {
      const directory = join(stableInput, artifactName);
      mkdirSync(directory, { recursive: true });
      for (const name of entry.source)
        writeFileSync(join(directory, name), `${artifactName}/${name}`);
    }
    const stableAssets = assemblePublicRelease({
      inputDirectory: stableInput,
      outputDirectory: stableOutput,
      releaseChannel: "stable",
    });
    assert(stableAssets.includes("latest-mac.yml"));
    assert(stableAssets.includes("beta-mac.yml"));
    assert(stableAssets.includes("Messenger-windows-x64-setup.exe"));
    assert(stableAssets.includes("Messenger-Beta-windows-arm64-setup.exe"));
    assert.deepEqual(
      stableAssets.filter((name) => name.endsWith(".yml")).sort(),
      ["beta-mac.yml", "latest-mac.yml"],
      "Only signed macOS packages may publish electron-updater metadata",
    );
    assert.equal(new Set(stableAssets).size, stableAssets.length);
    writeFileSync(
      join(inputDirectory, "linux-build-arm64", "unexpected.tmp"),
      "bad",
    );
    assert.throws(
      () =>
        assemblePublicRelease({
          inputDirectory,
          outputDirectory,
          releaseChannel: "beta",
        }),
      /does not exactly match/,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

async function testLegacyUpdaterBridge() {
  const asset = (name, marker = null) => ({
    browser_download_url: `https://example.invalid/${name}`,
    name,
    text:
      marker == null
        ? "version: 1.3.0\n"
        : `version: 1.3.1-beta.41\nmigrationBridge: ${marker}\n`,
  });
  const legacyRelease = (tag, channel, prerelease) => ({
    assets: legacyMetadataNames(channel).map((name) => asset(name)),
    draft: false,
    prerelease,
    tag_name: tag,
  });
  const readAsset = async (item) => item.text;

  assert(compareReleaseTags("v1.3.1-beta.40", "v1.3.1-beta.41") < 0);
  assert(compareReleaseTags("v1.3.1-beta.41", "v1.3.1") < 0);
  await assert.rejects(
    resolveLegacyBridgeChannels({
      approvals: {},
      currentTag: "v1.3.1-beta.41",
      readAsset,
      releaseChannel: "beta",
      releases: [legacyRelease("v1.3.1-beta.40", "beta", true)],
    }),
    /MESSENGER_LEGACY_UPDATER_BRIDGE_BETA_TAG/,
  );
  assert.deepEqual(
    await resolveLegacyBridgeChannels({
      approvals: { beta: "v1.3.1-beta.41" },
      currentTag: "v1.3.1-beta.41",
      readAsset,
      releaseChannel: "beta",
      releases: [legacyRelease("v1.3.1-beta.40", "beta", true)],
    }),
    ["beta"],
  );
  const completedBridge = {
    assets: legacyMetadataNames("beta").map((name) => asset(name, 1)),
    draft: false,
    prerelease: true,
    tag_name: "v1.3.1-beta.41",
  };
  assert.deepEqual(
    await resolveLegacyBridgeChannels({
      approvals: {},
      currentTag: "v1.3.1-beta.41",
      readAsset,
      releaseChannel: "beta",
      releases: [completedBridge],
    }),
    ["beta"],
    "A release rerun must reproduce the already-published bridge",
  );
  assert.deepEqual(
    await resolveLegacyBridgeChannels({
      approvals: { beta: "v1.3.1-beta.42" },
      currentTag: "v1.3.1-beta.42",
      readAsset,
      releaseChannel: "beta",
      releases: [
        legacyRelease("v1.3.1-beta.40", "beta", true),
        completedBridge,
      ],
    }),
    [],
    "A marked bridge must end the compatibility window even if an approval is advanced",
  );
  assert.deepEqual(
    await resolveLegacyBridgeChannels({
      approvals: { stable: "v1.3.1" },
      currentTag: "v1.3.1",
      readAsset,
      releaseChannel: "stable",
      releases: [legacyRelease("v1.3.0", "stable", false), completedBridge],
    }),
    ["stable"],
    "Stable may bridge after beta has already completed its one-release bridge",
  );
  const partial = legacyRelease("v1.3.1-beta.40", "beta", true);
  partial.assets.pop();
  await assert.rejects(
    resolveLegacyBridgeChannels({
      approvals: { beta: "v1.3.1-beta.41" },
      currentTag: "v1.3.1-beta.41",
      readAsset,
      releaseChannel: "beta",
      releases: [partial],
    }),
    /incomplete beta legacy updater contract/,
  );

  const temporaryDirectory = mkdtempSync(
    join(tmpdir(), "messenger-legacy-bridge-test-"),
  );
  try {
    const inputDirectory = join(temporaryDirectory, "input");
    const outputDirectory = join(temporaryDirectory, "output");
    const bridgeChannels = ["stable", "beta"];
    const contract = expectedPublicReleaseContract("stable", bridgeChannels);
    const version = JSON.parse(
      readFileSync(join(repositoryRoot, "package.json"), "utf8"),
    ).version;
    const singleChannelPolicy = join(temporaryDirectory, "single-policy.json");
    writeLegacyBridgePolicy({
      channels: "beta",
      outputPath: singleChannelPolicy,
      releaseChannel: "beta",
      version,
    });
    assert.deepEqual(
      JSON.parse(readFileSync(singleChannelPolicy, "utf8")),
      { channels: ["beta"], version },
    );
    for (const [artifactName, entry] of Object.entries(contract)) {
      const directory = join(inputDirectory, artifactName);
      mkdirSync(directory, { recursive: true });
      for (const name of entry.source) {
        const contents =
          name === "bridge-policy.json"
            ? JSON.stringify({ channels: bridgeChannels, version })
            : `${artifactName}/${name}`;
        writeFileSync(join(directory, name), contents);
      }
    }
    const output = assemblePublicRelease({
      inputDirectory,
      legacyBridgeChannels: bridgeChannels,
      outputDirectory,
      releaseChannel: "stable",
    });
    assert(output.includes("Messenger-windows-setup.exe"));
    assert(output.includes("Messenger-Beta-windows-setup.exe"));
    for (const channel of bridgeChannels) {
      for (const name of legacyMetadataNames(channel))
        assert(output.includes(name), `Missing bridge metadata ${name}`);
    }
    const windows = yaml.load(
      readFileSync(join(outputDirectory, "latest.yml"), "utf8"),
    );
    assert.equal(windows.migrationBridge, 1);
    assert.equal(windows.path, "Messenger-windows-setup.exe");
    assert.equal(windows.files.length, 1);
    const windowsContents = readFileSync(join(outputDirectory, windows.path));
    assert.equal(
      windows.sha512,
      createHash("sha512").update(windowsContents).digest("base64"),
    );
    const linuxArm = yaml.load(
      readFileSync(join(outputDirectory, "beta-linux-arm64.yml"), "utf8"),
    );
    assert.equal(linuxArm.migrationBridge, 1);
    assert.equal(
      linuxArm.path,
      "facebook-messenger-desktop-beta-arm64.AppImage",
    );
    assert.deepEqual(
      linuxArm.files.map((entry) => entry.url),
      [
        "facebook-messenger-desktop-beta-arm64.AppImage",
        "facebook-messenger-desktop-beta-arm64.deb",
        "facebook-messenger-desktop-beta-aarch64.rpm",
      ],
    );
    const policyPath = join(
      inputDirectory,
      "legacy-updater-bridge-build",
      "bridge-policy.json",
    );
    writeFileSync(
      policyPath,
      JSON.stringify({ channels: "stable,beta", version }),
    );
    assert.throws(
      () =>
        assemblePublicRelease({
          inputDirectory,
          legacyBridgeChannels: bridgeChannels,
          outputDirectory,
          releaseChannel: "stable",
        }),
      /policy channels must be an array/,
    );
    writeFileSync(policyPath, JSON.stringify({ channels: ["beta"], version }));
    assert.throws(
      () =>
        assemblePublicRelease({
          inputDirectory,
          legacyBridgeChannels: bridgeChannels,
          outputDirectory,
          releaseChannel: "stable",
        }),
      /policy does not match/,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function testUpdaterTrustUtilities() {
  assert(compareVersions("v1.3.1-beta.40", "v1.3.1-beta.41") < 0);
  assert(compareVersions("v1.3.1-beta.41", "v1.3.1") < 0);
  assert(compareVersions("v1.3.1", "v1.3.0") > 0);
  assert.equal(resolveNativeMacArchitecture("x64"), "x86_64");
  assert.equal(resolveNativeMacArchitecture("arm64"), "arm64");
  const executablePath =
    "/private/tmp/Messenger Beta.app/Contents/MacOS/Messenger Beta";
  assert.deepEqual(
    parseExecutableProcesses(
      [
        `  41 ${executablePath}`,
        `  42 ${executablePath} --automatic-relaunch`,
        "  43 /private/tmp/Messenger Beta.app/Contents/Frameworks/Messenger Beta Helper",
      ].join("\n"),
      executablePath,
      41,
    ),
    [{ command: `${executablePath} --automatic-relaunch`, pid: 42 }],
  );
  const temporaryDirectory = mkdtempSync(
    join(tmpdir(), "messenger-checksum-test-"),
  );
  try {
    const artifact = join(temporaryDirectory, "Messenger.zip");
    writeFileSync(artifact, "trusted fixture");
    const digest = createHash("sha256").update("trusted fixture").digest("hex");
    assert.equal(
      validateChecksumEntry(
        `${digest}  Messenger.zip\n`,
        "Messenger.zip",
        artifact,
      ),
      digest,
    );
    assert.throws(
      () =>
        validateChecksumEntry(
          `${digest} *Messenger.zip\n`,
          "Messenger.zip",
          artifact,
        ),
      /malformed/,
    );
    assert.throws(
      () =>
        validateChecksumEntry(
          `${"0".repeat(64)}  Messenger.zip\n`,
          "Messenger.zip",
          artifact,
        ),
      /does not authenticate/,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function testBuilderContract() {
  assert.throws(
    () =>
      loadBuilderConfig({
        MESSENGER_REQUIRE_RELEASE_SIGNING: "true",
      }),
    /CSC_NAME is required/,
  );
  const unsigned = loadBuilderConfig({});
  assert.equal(unsigned.afterSign, "./scripts/notarize-macos.cjs");
  assert.equal(unsigned.forceCodeSigning, false);
  assert.equal(unsigned.mac.notarize, false);

  const signed = loadBuilderConfig({
    CSC_NAME: "Example (TEAM123456)",
    FORCE_BETA_BUILD: "true",
    MESSENGER_REQUIRE_RELEASE_SIGNING: "true",
  }, ["--mac"]);
  assert.equal(signed.forceCodeSigning, true);
  assert.equal(signed.mac.identity, "Example (TEAM123456)");
  assert.equal(signed.mac.hardenedRuntime, true);
  assert.equal(signed.mac.minimumSystemVersion, "12.0.0");
  assert.equal(signed.mac.notarize, false);
  assert.equal(signed.appId, "com.facebook.messenger.desktop.beta");
  assert.equal(signed.productName, "Messenger Beta");
  assert.equal(signed.mac.artifactName, "Messenger-Beta-macos-${arch}.${ext}");
  assert.deepEqual(signed.publish, [
    {
      provider: "generic",
      url: "https://raw.githubusercontent.com/apotenza92/facebook-messenger-desktop/updates/beta",
      channel: "beta",
    },
  ]);
  const stablePublish = [
    {
      provider: "generic",
      url: "https://raw.githubusercontent.com/apotenza92/facebook-messenger-desktop/updates/stable",
      channel: "latest",
    },
  ];
  assert.deepEqual(
    loadBuilderConfig({}, ["--win"]).publish,
    stablePublish,
    "Stable Windows packages must generate metadata for the stable authenticated feed",
  );
  assert.deepEqual(
    loadBuilderConfig({ FORCE_BETA_BUILD: "true" }, ["--win"]).publish,
    signed.publish,
    "Beta-branded Windows packages from a stable release must generate beta metadata",
  );
  assert.deepEqual(
    loadBuilderConfig({}, ["--win"], "1.4.1-beta.1").publish,
    signed.publish,
    "Native beta Windows packages must generate metadata for the beta authenticated feed",
  );
  assert.deepEqual(
    loadBuilderConfig({}, ["--linux"]).publish,
    stablePublish,
    "Stable AppImage packages must generate metadata for the stable authenticated feed",
  );
  assert.deepEqual(
    loadBuilderConfig({ FORCE_BETA_BUILD: "true" }, ["--linux"]).publish,
    signed.publish,
    "Beta-branded AppImages from a stable release must generate beta metadata",
  );
  assert.deepEqual(
    loadBuilderConfig({}, ["--linux"], "1.4.1-beta.1").publish,
    signed.publish,
    "Native beta AppImages must generate metadata for the beta authenticated feed",
  );
  assert.deepEqual(signed.extraResources, [
    {
      from: "build/update-trust/root.json",
      to: "update-trust/root.json",
    },
  ]);
  assert(signed.files.includes("release-contract.cjs"));
  assert.deepEqual(
    parseMachOMinimumVersions(`
      cmd LC_BUILD_VERSION
    minos 12.0
      cmd LC_VERSION_MIN_MACOSX
  version 11.0
    `),
    ["12.0", "11.0"],
  );
  assert.equal(compareMacosVersions("12.0", "12.0.0"), 0);
  assert.equal(compareMacosVersions("11.7", "12.0"), -1);
  assert.equal(compareMacosVersions("13.0", "12.0"), 1);
}

function testWorkflowContract() {
  const workflow = readFileSync(
    join(repositoryRoot, ".github", "workflows", "release.yml"),
    "utf8",
  );
  // Generated Homebrew casks must pass `brew style`, which rejects
  // inconsistent indentation between top-level cask stanzas.
  const caskHeredocs = [
    ...workflow.matchAll(/cat > '(Casks\/[^']+\.rb)' << EOF\n([\s\S]*?)\n\s*EOF\n/g),
  ];
  assert.ok(caskHeredocs.length >= 2, "expected stable and beta cask heredocs");
  for (const [, caskPath, body] of caskHeredocs) {
    const lines = body.split("\n");
    const baseIndent = lines[0].match(/^ */)[0].length;
    for (const line of lines) {
      if (
        /^\s*(version|on_arm do|on_intel do|name|desc|homepage|livecheck do|depends_on|app|zap trash:)\b/.test(
          line,
        )
      ) {
        assert.equal(
          line.match(/^ */)[0].length - baseIndent,
          2,
          `${caskPath} stanza is not indented one level: ${line.trim()}`,
        );
      }
    }
  }
  const packageLock = JSON.parse(
    readFileSync(join(repositoryRoot, "package-lock.json"), "utf8"),
  );
  const releaseScript = readFileSync(
    join(repositoryRoot, "scripts", "release.sh"),
    "utf8",
  );
  const macSigningScript = readFileSync(
    join(repositoryRoot, "scripts", "build-signed-macos.mjs"),
    "utf8",
  );
  const macUpdaterScript = readFileSync(
    join(repositoryRoot, "scripts", "test-macos-updater-e2e.mjs"),
    "utf8",
  );
  assert.match(
    macSigningScript,
    /notarizeFinalDistributable\(\s*artifactPath,/,
    "The immutable final ZIP must receive its own notarization submission",
  );
  assert.match(
    macSigningScript,
    /contract\.distributableNotarizationName/,
  );
  const windowsInstallerTest = readFileSync(
    join(repositoryRoot, "scripts", "test-windows-installer.ps1"),
    "utf8",
  );
  const linuxVmSmokeTest = readFileSync(
    join(repositoryRoot, "scripts", "test-issue53-linux-vm-smoke.sh"),
    "utf8",
  );
  const afterPackScript = readFileSync(
    join(repositoryRoot, "scripts", "after-pack.js"),
    "utf8",
  );
  const jobSource = (source, jobId) => {
    const match = source.match(
      new RegExp(
        `^  ${jobId}:\\n([\\s\\S]*?)(?=^  [A-Za-z0-9_-]+:\\n|(?![\\s\\S]))`,
        "m",
      ),
    );
    assert(match, `Workflow job ${jobId} is missing`);
    return match[1];
  };
  const validateRelease = jobSource(workflow, "validate-release");
  assert.match(workflow, /^on:\n  push:\n    tags:\n      - "v\*"/m);
  assert.doesNotMatch(
    workflow,
    /^\s*(?:pull_request|pull_request_target|workflow_run|workflow_dispatch):/m,
  );
  assert.match(validateRelease, /Verify tag and main provenance/);
  assert.match(validateRelease, /test "\$TAG_COMMIT" = "\$GITHUB_SHA"/);
  assert.match(validateRelease, /test "\$TAG_COMMIT" = "\$MAIN_COMMIT"/);
  assert(
    validateRelease.includes(
      "const prerelease = /^v\\d+\\.\\d+\\.\\d+-beta\\.[1-9]\\d*$/.test(tag);",
    ),
    "Hosted release grammar must accept only numbered beta prereleases",
  );
  assert.doesNotMatch(
    validateRelease,
    /resolveNonMacUpdaterPredecessor\(packageJson\.version\)/,
    "Routine releases must not resolve an N-1 updater predecessor",
  );
  assert.doesNotMatch(workflow, /contains\(github\.ref/);
  assert.doesNotMatch(workflow, /\balpha\b|\brc\b/);
  const releaseJob = jobSource(workflow, "release");
  assert.match(
    releaseJob,
    /environment:\s*\n\s+name:\s*\$\{\{ needs\.validate-release\.outputs\.release_environment \}\}/,
  );
  assert.match(
    releaseJob,
    /printf 'x-access-token:%s' "\$GITHUB_TOKEN" \| base64 \| tr -d '\\r\\n'/,
    "GitHub authorization must remain a single HTTP header even when base64 wraps long tokens",
  );
  assert.equal(
    (
      workflow.match(
        /needs\.validate-release\.outputs\.release_environment/g,
      ) ?? []
    ).length,
    1,
    "Stable/beta publication approval must gate only the final release job",
  );
  assert.match(workflow, /environment:\s*release-signing/);
  assert.doesNotMatch(validateRelease, /runner:\s*'macos-(?:15|26)(?:-intel)?'/);
  const buildMacos = jobSource(workflow, "build-macos");
  assert.match(buildMacos, /runner:\s*macos-26\b/);
  assert.match(buildMacos, /runner:\s*macos-26-intel\b/);
  assert.doesNotMatch(buildMacos, /runner:\s*macos-15(?:-intel)?\b/);
  assert.match(buildMacos, /DEVELOPER_DIR:\s*\/Applications\/Xcode_26\.3\.app\/Contents\/Developer/);
  assert.match(workflow, /APPLE_SIGNING_CERTIFICATE_P12_BASE64/);
  assert.match(workflow, /APPLE_NOTARYTOOL_KEY_P8_BASE64/);
  assert.match(
    workflow,
    /APPLE_NOTARYTOOL_KEY_ID:\s*\$\{\{ vars\.APPLE_NOTARYTOOL_KEY_ID \}\}/,
  );
  assert.match(
    workflow,
    /APPLE_NOTARYTOOL_ISSUER_ID:\s*\$\{\{ vars\.APPLE_NOTARYTOOL_ISSUER_ID \}\}/,
  );
  assert.doesNotMatch(workflow, /secrets\.APPLE_NOTARYTOOL_KEY_ID/);
  assert.doesNotMatch(workflow, /secrets\.APPLE_NOTARYTOOL_ISSUER_ID/);
  assert.match(workflow, /APPLE_SIGNING_CERTIFICATE_SHA256/);
  assert.doesNotMatch(workflow, /APPLE_PRIOR_SIGNING_CERTIFICATE_SHA256/);
  assert.match(workflow, /brew list openssl@3/);
  assert.match(workflow, /node-version:\s*"22\.12\.0"/);
  assert.doesNotMatch(workflow, /node-version:\s*"20"/);
  assert.match(workflow, /npm run test:icons:local/);
  assert.doesNotMatch(workflow, /npm run generate-icons/);
  assert.match(macSigningScript, /function resolveOpenSsl3Binary/);
  assert.match(macSigningScript, /openssl@3/);
  assert.match(macSigningScript, /startsWith\("OpenSSL 3\."\)/);
  assert.doesNotMatch(macSigningScript, /run\("openssl",\s*\[/);
  assert.match(
    macUpdaterScript,
    /`--extract-certificates=\$\{certificatePrefix\}`/,
  );
  assert.doesNotMatch(
    macUpdaterScript,
    /"--extract-certificates",\s*certificatePrefix/,
  );
  assert.match(windowsInstallerTest, /\$ProcessTimeoutMilliseconds = 300000/);
  assert.match(
    windowsInstallerTest,
    /\$deadline = \[DateTime\]::UtcNow\.AddMilliseconds\(\$ProcessTimeoutMilliseconds\)/,
  );
  assert.match(
    windowsInstallerTest,
    /while \(\(-not \(Test-Path -LiteralPath \$applicationPath -PathType Leaf\)\)/,
  );
  assert.match(windowsInstallerTest, /Expected executable:/);
  assert.match(windowsInstallerTest, /Observed top-level paths:/);
  assert.match(windowsInstallerTest, /Get-MpThreatDetection/);
  assert.match(windowsInstallerTest, /ThreatID/);
  assert(
    windowsInstallerTest.includes(
      `@('/S', "/D=$installDirectory")`,
    ),
    "Windows installer smoke must use an explicit isolated installation directory",
  );
  assert.doesNotMatch(windowsInstallerTest, /Join-Path \$environment\.LOCALAPPDATA 'Programs'/);
  assert.match(windowsInstallerTest, /with remaining paths:/);
  assert.match(linuxVmSmokeTest, /dbus-run-session -- flatpak install --user/);
  assert.match(linuxVmSmokeTest, /dbus-run-session -- flatpak run --user/);
  assert.match(linuxVmSmokeTest, /dbus-run-session -- flatpak uninstall --user/);
  assert.match(linuxVmSmokeTest, /dbus-run-session -- flatpak info --user/);
  assert.equal(loadBuilderConfig({}, ["--win"]).nsis.runAfterFinish, false);
  assert.equal(loadBuilderConfig({}, ["--win"]).nsis.useZip, true);
  // Maximum compression made the Windows installer take about seven times
  // longer to build for a 0.3% smaller download. Linux keeps maximum because
  // its AppImage grows by about 30% without it.
  assert.equal(loadBuilderConfig({}, ["--win"]).compression, "normal");
  assert.equal(loadBuilderConfig({}, ["--linux"]).compression, "maximum");
  assert.equal(loadBuilderConfig({}, ["--mac"]).compression, "maximum");
  assert.equal(packageLock.packages["node_modules/sharp"].version, "0.35.5");
  assert(packageLock.packages["node_modules/@img/sharp-win32-arm64"]);
  assert.match(afterPackScript, /RESOLVED=\$\(readlink -f -- "\$SELF"/);
  assert.match(
    afterPackScript,
    /DIR=\$\(CDPATH= cd -- "\$\(dirname -- "\$SELF"\)" && pwd\)/,
  );
  assert.match(workflow, /stable-release/);
  assert.match(workflow, /beta-release/);
  assert.match(workflow, /runner:\s*windows-11-arm/);
  const buildWindows = jobSource(workflow, "build-windows");
  assert.match(
    buildWindows,
    /name:\s*Upload artifacts[\s\S]*?if:\s*always\(\)[\s\S]*?name:\s*windows-input-\$\{\{ matrix\.arch \}\}/,
  );
  assert.match(workflow, /runner:\s*ubuntu-24\.04-arm/);
  assert.doesNotMatch(workflow, /macos-updater-e2e:/);
  assert.doesNotMatch(workflow, /nonmac-updater-e2e:/);
  assert.doesNotMatch(workflow, /environment:\s*\$\{\{ matrix\.channel \}\}-updater-verification/);
  assert.match(
    workflow,
    /prepare-homebrew-publication:[\s\S]*?runs-on:\s*macos-15[\s\S]*?brew tap apotenza92\/tap\s+brew trust --tap apotenza92\/tap[\s\S]*?brew audit --cask --strict "\$qualified_cask"[\s\S]*?brew install --cask "\$qualified_cask"[\s\S]*?xcrun stapler validate[\s\S]*?spctl --assess/,
  );
  assert.doesNotMatch(
    workflow,
    /brew audit --cask --strict "\$(?:CASK_PATH|cask_path|TAP_CASK_PATH)"/,
  );
  assert.doesNotMatch(
    workflow,
    /APPLE_ID|APPLE_APP_SPECIFIC_PASSWORD|CSC_LINK|CSC_KEY_PASSWORD/,
  );
  assert.doesNotMatch(
    workflow,
    /update-winget|winget_matrix|WINGET_CREATE_GITHUB_TOKEN|winget-create|create-winget-manifests/,
  );
  assert.doesNotMatch(workflow, /git clone https:\/\/x-access-token:/);
  assert.doesNotMatch(workflow, /merge-multiple:\s*true/);
  assert.doesNotMatch(workflow, /gh api --method DELETE/);
  assert.doesNotMatch(workflow, /gh release upload[^\n]*--clobber/);
  assert.match(workflow, /Draft release contains unexpected asset/);
  assert.match(
    workflow,
    /gh release view "\$TAG" --repo "\$REPOSITORY" --json assets --jq '\.assets\[\]\.name'/,
  );
  assert.match(workflow, /MISSING_ASSETS/);
  assert.match(workflow, /cmp "artifacts\/release\/\$asset_name"/);
  assert.doesNotMatch(
    workflow,
    /environment:\s*\$\{\{ matrix\.channel \}\}-updater-verification/,
  );
  assert.match(workflow, /--skip-launch/);
  assert.match(
    workflow,
    /Verify and launch signed package without release credentials/,
  );
  assert.match(workflow, /test-windows-installer\.ps1/);
  assert.match(workflow, /Windows remains unsigned/);
  assert.match(workflow, /not trusted N-1 automatic updating/);
  const bridgeResolver = jobSource(workflow, "resolve-legacy-updater-bridge");
  assert.match(
    bridgeResolver,
    /MESSENGER_LEGACY_UPDATER_BRIDGE_BETA_TAG:\s*\$\{\{ vars\.MESSENGER_LEGACY_UPDATER_BRIDGE_BETA_TAG \}\}/,
  );
  assert.match(
    bridgeResolver,
    /MESSENGER_LEGACY_UPDATER_BRIDGE_STABLE_TAG:\s*\$\{\{ vars\.MESSENGER_LEGACY_UPDATER_BRIDGE_STABLE_TAG \}\}/,
  );
  assert.match(bridgeResolver, /legacy-updater-bridge\.mjs resolve/);
  const bridgeBuilder = jobSource(workflow, "build-windows-legacy-bridge");
  assert.match(bridgeBuilder, /--win nsis --x64 --arm64 --publish=never/);
  assert.match(bridgeBuilder, /-LegacyBridge/);
  assert.match(bridgeBuilder, /legacy-updater-bridge\.mjs policy/);
  assert.doesNotMatch(bridgeBuilder, /ConvertTo-Json/);
  assert.doesNotMatch(
    bridgeBuilder,
    /name:\s*Setup Node\.js\s*\n\s*if:/,
    "The policy-only path must still set up the pinned Node.js runtime",
  );
  assert.match(
    bridgeBuilder,
    /name:\s*Install policy dependencies[\s\S]*?npm ci --ignore-scripts[\s\S]*?name:\s*Record exact bridge policy/,
    "The empty-bridge policy path must install its metadata dependencies before recording policy",
  );
  assert.match(
    bridgeBuilder,
    /needs\.resolve-legacy-updater-bridge\.outputs\.enabled == 'true'/,
  );
  assert.match(
    jobSource(workflow, "release"),
    /--legacy-bridge-channels "\$\{\{ needs\.resolve-legacy-updater-bridge\.outputs\.channels \}\}"/,
  );
  assert.doesNotMatch(workflow, /release\/(?:latest|beta)\.yml/);
  assert.doesNotMatch(workflow, /release\/(?:latest|beta)-linux/);
  assert.match(workflow, /Assemble exact unsigned Windows installers/);
  assert.match(workflow, /Install, launch, and uninstall native DEB packages/);
  assert.match(
    jobSource(workflow, "build-windows"),
    /name: Install, launch, and uninstall native NSIS packages\s+if: matrix\.arch == 'x64'/,
    "Ordinary releases must keep the slow native ARM64 NSIS lifecycle out of the critical path",
  );
  assert.match(
    jobSource(workflow, "build-linux"),
    /name: Install, launch, and uninstall native DEB packages\s+if: matrix\.arch == 'x64'/,
    "Ordinary releases must keep the slow native ARM64 DEB lifecycle out of the critical path",
  );
  assert.match(
    jobSource(workflow, "build-linux"),
    /name: Install, launch, and uninstall native RPM packages\s+if: matrix\.arch == 'x64'/,
    "Ordinary releases must keep the slow native ARM64 RPM lifecycle out of the critical path",
  );
  assert.match(
    workflow,
    /desktop_file="\/usr\/share\/applications\/\$package_name\.desktop"/,
  );
  assert.match(
    workflow,
    /Categories=Network;InstantMessaging;Chat;/,
  );
  assert.match(
    workflow,
    /path "\*\/apps\/\$package_name\.png"/,
  );
  assert.match(workflow, /test-rpm-package\.sh/);
  assert.match(workflow, /test-issue53-linux-vm-smoke\.sh flatpak/);
  const rpmPackageAudit = readFileSync(
    join(repositoryRoot, "scripts", "test-rpm-package.sh"),
    "utf8",
  );
  assert.match(
    rpmPackageAudit,
    /desktop_file="\/usr\/share\/applications\/\$package_name\.desktop"/,
  );
  assert.match(rpmPackageAudit, /Categories=Network;InstantMessaging;Chat;/);
  assert.match(rpmPackageAudit, /path "\*\/apps\/\$package_name\.png"/);
  const linuxVmSmoke = readFileSync(
    join(repositoryRoot, "scripts", "test-issue53-linux-vm-smoke.sh"),
    "utf8",
  );
  assert.match(
    linuxVmSmoke,
    /flatpak\/exports\/share\/applications\/\$app_id\.desktop/,
  );
  assert.match(linuxVmSmoke, /\^Exec=\.\*flatpak run\.\*\$\{app_id\}/);
  assert.match(workflow, /FLATPAK_GNUPGHOME/);
  assert.match(workflow, /rm -rf "\$GNUPGHOME"/);
  assert.match(
    workflow,
    /X64_FLATPAK="artifacts\/linux\/facebook-messenger-desktop-x86_64\.flatpak"/,
  );
  assert.doesNotMatch(workflow, /X64_FLATPAK=\$\(find/);
  assert.match(workflow, /Continuing the published OSTree repository/);
  assert.match(workflow, /ostree --repo="\$REPO_PATH" fsck/);
  assert.match(workflow, /messenger-flatpak-publication-/);
  assert.match(workflow, /Apply this exact signed OSTree repository manually/);
  assert.match(workflow, /include-hidden-files:\s*true/);
  assert.match(workflow, /Verify the unauthenticated public release boundary/);
  for (const storeJob of [
    "prepare-homebrew-publication",
    "prepare-homebrew-beta-publication",
    "prepare-flatpak-publication",
  ]) {
    assert.match(
      jobSource(workflow, storeJob),
      /needs:\s*\[[^\]]*release[^\]]*\]/,
      `${storeJob} must wait for the public release boundary`,
    );
  }
  const homebrewCheckouts = workflow.match(
    /- name: Checkout Homebrew tap[\s\S]*?(?=\n\s+- name:)/g,
  );
  assert.equal(homebrewCheckouts?.length, 2);
  for (const checkout of homebrewCheckouts)
    assert.doesNotMatch(checkout, /HOMEBREW_TAP_TOKEN/);
  for (const homebrewJob of [
    "prepare-homebrew-publication",
    "prepare-homebrew-beta-publication",
  ]) {
    const source = jobSource(workflow, homebrewJob);
    assert.match(
      source,
      /gh release view[^\n]*--repo "\$GITHUB_REPOSITORY"/,
      `${homebrewJob} must identify the source repository outside a checkout`,
    );
    assert.match(
      source,
      /gh release download[^\n]*--repo "\$GITHUB_REPOSITORY"/,
      `${homebrewJob} must download from the source repository outside a checkout`,
    );
  }
  assert.match(workflow, /messenger-homebrew-publication-/);
  assert.match(workflow, /homebrew-publication\.tar\.gz/);
  assert.match(workflow, /actions\/attest@/);
  assert.match(workflow, /actions\/create-github-app-token@/);
  assert.match(workflow, /publish-homebrew-v1/);
  assert.doesNotMatch(workflow, /gh run watch/);
  assert.doesNotMatch(workflow, /HOMEBREW_TAP_DEPLOY_KEY/);
  const workflowDirectory = join(repositoryRoot, ".github", "workflows");
  const maintainedWorkflows = readdirSync(workflowDirectory)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .map((name) => readFileSync(join(workflowDirectory, name), "utf8"))
    .join("\n");
  assert.doesNotMatch(maintainedWorkflows, /\bgit (?:commit|push)\b/);
  assert.doesNotMatch(maintainedWorkflows, /HOMEBREW_TAP_TOKEN/);
  const ciWorkflow = readFileSync(join(workflowDirectory, "ci.yml"), "utf8");
  assert.match(ciWorkflow, /^on:\n  workflow_dispatch:\s*$/m);
  assert.doesNotMatch(
    ciWorkflow,
    /^\s*(?:push|pull_request|pull_request_target|workflow_run|schedule):/m,
    "CI must remain manual-only",
  );
  assert.match(ciWorkflow, /scope:[\s\S]*?options:\s*\n\s+- full\s*\n\s+- macos/);
  assert.match(ciWorkflow, /runner:\s*"macos-15"/);
  assert.match(ciWorkflow, /runner:\s*"macos-15-intel"/);
  assert.match(
    ciWorkflow,
    /nonmac-updater-e2e:[\s\S]*?if:\s*inputs\.scope == 'full'[\s\S]*?uses:\s*\.\/\.github\/workflows\/nonmac-updater-audit\.yml/,
    "Manual CI must retain all native Windows and AppImage updater gates",
  );
  assert.match(
    ciWorkflow,
    /version === "1\.4\.2"\) previousVersion = "1\.4\.0"/,
    "Manual CI must use the nearest published stable predecessor across the removed v1.4.1 release",
  );
  assert.match(
    jobSource(ciWorkflow, "build-macos"),
    /environment:\s*release-signing/,
    "Manual CI must use the protected macOS signing environment",
  );
  assert.match(jobSource(ciWorkflow, "build-macos"), /runner:\s*macos-26\b/);
  assert.match(jobSource(ciWorkflow, "build-macos"), /runner:\s*macos-26-intel\b/);
  assert.match(
    jobSource(ciWorkflow, "build-macos"),
    /DEVELOPER_DIR:\s*\/Applications\/Xcode_26\.3\.app\/Contents\/Developer/,
  );
  assert.match(
    ciWorkflow,
    /macos-updater-e2e:[\s\S]*?test-macos-updater-e2e\.mjs/,
    "Manual CI must retain signed macOS updater readiness gates",
  );
  // The Snap security rebuild is the only scheduled workflow: it rebuilds
  // published release tags to candidate, edge, and beta, and refreshes stable
  // only with a rebuild of the version stable already carries.
  const scheduledSnapRebuild = "snap-security-rebuild.yml";
  for (const name of readdirSync(workflowDirectory).filter(
    (candidate) =>
      (candidate.endsWith(".yml") || candidate.endsWith(".yaml")) &&
      candidate !== scheduledSnapRebuild,
  )) {
    assert.doesNotMatch(
      readFileSync(join(workflowDirectory, name), "utf8"),
      /^\s*schedule:/m,
      `${name}: maintained workflows must not run on a schedule`,
    );
  }
  assert.equal(
    existsSync(join(repositoryRoot, ".github", "dependabot.yml")),
    false,
    "Dependabot must remain disabled while unattended maintenance is paused",
  );
  assert.doesNotMatch(maintainedWorkflows, /https:\/\/x-access-token:/);
  for (const name of readdirSync(workflowDirectory).filter(
    (candidate) => candidate.endsWith(".yml") || candidate.endsWith(".yaml"),
  )) {
    const source = readFileSync(join(workflowDirectory, name), "utf8");
    if (!source.includes("secrets.")) continue;
    const eventSection = source.match(/^on:\n([\s\S]*?)(?=^[^\s])/m)?.[1] ?? "";
    const events = [...eventSection.matchAll(/^  ([A-Za-z0-9_-]+):/gm)].map(
      (match) => match[1],
    );
    const allowedEvents =
      name === "release.yml"
        ? new Set(["push"])
        : name === "nonmac-updater-audit.yml"
          ? new Set(["workflow_call", "workflow_dispatch"])
        : name === scheduledSnapRebuild
          ? new Set(["schedule", "workflow_dispatch"])
        : new Set(["workflow_dispatch"]);
    assert(events.length > 0, `${name} must declare an explicit trusted event`);
    for (const event of events) {
      assert(
        allowedEvents.has(event),
        `${name} exposes secrets to non-allowlisted event ${event}`,
      );
    }
    assert.doesNotMatch(
      source,
      /^\s*(?:pull_request|pull_request_target|workflow_run):/m,
      `${name} must not expose release or store secrets to untrusted events`,
    );
  }
  for (const line of maintainedWorkflows
    .split(/\r?\n/)
    .filter(
      (candidate) =>
        candidate.trim().startsWith("uses:") &&
        !candidate.trim().startsWith("uses: ./"),
    )) {
    assert.match(
      line,
      /@[a-f0-9]{40}(?:\s+#|\s*$)/,
      `Action is not pinned to a full commit: ${line.trim()}`,
    );
  }
  assert.match(releaseScript, /Type \\"yes do it\\" to continue/);
  assert.match(
    releaseScript,
    /\[ \"\$STABLE_CONFIRMATION\" != \"yes do it\" \]/,
  );
  assert.match(releaseScript, /git status --porcelain/);

  const snapPromotion = readFileSync(
    join(workflowDirectory, "snap-promote.yml"),
    "utf8",
  );
  assert.doesNotMatch(snapPromotion, /\bschedule:/);
  assert.match(snapPromotion, /permissions:\s*\n\s+contents:\s*read/);
  assert.doesNotMatch(jobSource(snapPromotion, "plan"), /secrets\./);
  assert.match(
    jobSource(snapPromotion, "promote_beta"),
    /environment:\s*snap-beta-promotion/,
  );
  assert.match(
    jobSource(snapPromotion, "promote_stable"),
    /environment:\s*snap-stable-promotion/,
  );
  assert.match(
    jobSource(snapPromotion, "publish_arm64_rescue_edge"),
    /environment:\s*snap-edge-release/,
  );
  assert.doesNotMatch(
    jobSource(snapPromotion, "build_arm64_rescue"),
    /environment:|secrets\./,
  );
  const snapRescue = readFileSync(
    join(workflowDirectory, "snap-arm64-rescue.yml"),
    "utf8",
  );
  assert.match(snapRescue, /permissions:\s*\n\s+contents:\s*read/);
  assert.doesNotMatch(
    jobSource(snapRescue, "build-arm64"),
    /environment:|secrets\./,
  );
  assert.match(
    jobSource(snapRescue, "publish-edge"),
    /environment:\s*snap-edge-release/,
  );
  assert.match(
    readFileSync(join(workflowDirectory, "snap-security-refresh.yml"), "utf8"),
    /environment:\s*snap-beta-promotion/,
  );
  const snapRebuild = readFileSync(
    join(workflowDirectory, scheduledSnapRebuild),
    "utf8",
  );
  assert.match(snapRebuild, /^on:\n  schedule:\n    - cron: "[^"]+"\n  workflow_dispatch:/m);
  assert.match(snapRebuild, /^permissions:\n  contents: read/m);
  assert.doesNotMatch(jobSource(snapRebuild, "plan"), /secrets\.|environment:/);
  assert.match(jobSource(snapRebuild, "plan"), /scripts\/snap-rebuild-plan\.sh/);
  const snapRebuildBuild = jobSource(snapRebuild, "build");
  assert.match(snapRebuildBuild, /environment:\s*snap-security-rebuild/);
  assert.match(snapRebuildBuild, /github\.ref == 'refs\/heads\/main'/);
  assert.match(snapRebuildBuild, /ref: refs\/tags\/\$\{\{ matrix\.tag \}\}/);
  assert.match(snapRebuildBuild, /git merge-base --is-ancestor HEAD origin\/main/);
  assert.match(snapRebuildBuild, /case "\$UPLOAD_CHANNEL" in edge \| candidate\)/);
  assert.match(
    jobSource(snapRebuild, "verify_and_release"),
    /environment:\s*snap-beta-promotion/,
  );
  const stableRelease =
    /\bstable\b[^\n]*(?:--release|snapcraft (?:release|promote))|(?:--release|snapcraft (?:release|promote))[^\n]*\bstable\b|--to-channel/;
  for (const job of ["plan", "check_credentials", "build", "verify_and_release"]) {
    assert.doesNotMatch(
      jobSource(snapRebuild, job),
      stableRelease,
      `snap-security-rebuild ${job} must never release or promote to stable`,
    );
  }
  assert.doesNotMatch(snapRebuild, /--to-channel/);
  const snapRebuildStable = jobSource(snapRebuild, "refresh_stable");
  assert.match(snapRebuildStable, /environment:\s*snap-stable-promotion/);
  assert.match(snapRebuildStable, /needs\.plan\.outputs\.stable_refresh != ''/);
  assert.match(snapRebuildStable, /inputs\.dry_run != true/);
  assert.match(snapRebuildStable, /!cancelled\(\) && needs\.plan\.result == 'success'/);
  assert.match(snapRebuildStable, /concurrency:\s*\n\s+group: snap-stable-channel/);
  // Stable must be re-checked for the planned version right before each release.
  assert.match(
    snapRebuildStable,
    /\.channel\.risk == "stable" and \.channel\.architecture == \$arch\)\] \| first \| \.version == \$version/,
  );
  assert.match(
    snapRebuildStable,
    /stable_carries_version\n\s+\{ yes \|\| true; \} \| snapcraft release "\$SNAP_NAME" "\$AMD64_REVISION" stable\n\s+stable_carries_version\n\s+\{ yes \|\| true; \} \| snapcraft release "\$SNAP_NAME" "\$ARM64_REVISION" stable/,
  );
  assert.equal(
    [...snapRebuildStable.matchAll(/snapcraft release/g)].length,
    2,
    "The stable refresh releases exactly the two rebuilt revisions",
  );
  for (const job of ["promote_stable", "promote_stable_after_rescue"]) {
    assert.match(
      jobSource(snapPromotion, job),
      /concurrency:\s*\n\s+group: snap-stable-channel/,
      `${job} must share the stable channel concurrency group`,
    );
  }
  assert.match(
    jobSource(snapRebuild, "check_credentials"),
    /environment:\s*snap-security-rebuild[\s\S]*snapcraft whoami/,
  );
  assert.match(snapRebuildBuild, /- check_credentials/);
  assert.match(snapRebuild, /case "\$channel" in edge \| beta\) ;; \*\) exit 1 ;; esac/);
  // `yes` exits non-zero on SIGPIPE; under pipefail it must not fail the release.
  assert.match(snapRebuild, /\{ yes \|\| true; \} \| snapcraft release "\$SNAP_NAME" "\$AMD64_REVISION" "\$channel"/);
  assert.doesNotMatch(maintainedWorkflows, /^\s*yes \| snapcraft/m);

  const updaterHarness = readFileSync(
    join(repositoryRoot, "scripts", "test-macos-updater-e2e.mjs"),
    "utf8",
  );
  assert.match(updaterHarness, /validateChecksumEntry/);
  assert.match(updaterHarness, /"attestation",\s*"verify"/);
  assert.match(updaterHarness, /"--verify", "--deep", "--strict"/);
  assert.match(updaterHarness, /"stapler", "validate"/);
  assert.match(updaterHarness, /"spctl"/);
  assert.match(updaterHarness, /updated-runtime-started/);
  assert.match(updaterHarness, /manual-runtime-started/);
  assert.match(updaterHarness, /waitForAutomaticRelaunch/);
  assert.match(updaterHarness, /proveRejectedReplacement/);
  assert.match(updaterHarness, /cleanupOwnedUpdaterMarker/);
  assert.match(updaterHarness, /MESSENGER_MAC_UPDATER_ALLOW_REAL_USER_DATA/);
  assert.match(updaterHarness, /seedInstallSourceCache/);
  assert.match(updaterHarness, /move-to-applications-prompted\.json/);
  assert.match(updaterHarness, /isolateUpdaterCache/);
  assert.match(updaterHarness, /restoreUpdaterCache/);
  assert.match(updaterHarness, /"LOGNAME"/);
  assert.match(updaterHarness, /"SHELL"/);
  assert.match(updaterHarness, /"USER"/);
  assert.match(updaterHarness, /observed events=/);
  assert.match(updaterHarness, /feed requests=/);
  assert.match(updaterHarness, /stderr tail=/);
  assert.doesNotMatch(updaterHarness, /detached:\s*true/);
  assert.match(
    updaterHarness,
    /expectedEvent:\s*"update-downloaded"[\s\S]*?name:\s*"wrong-signature"/,
  );
  assert.doesNotMatch(
    updaterHarness,
    /expectedEvent:\s*"updated-runtime-started"/,
  );
  assert.match(
    updaterHarness,
    /Bootstrap is forbidden because eligible prior release/,
  );
  assert.match(updaterHarness, /return arch === "x64" \? "x86_64"/);
  assert(
    updaterHarness.indexOf("findPreviousEligibleRelease(") <
      updaterHarness.lastIndexOf("if (!previous)"),
    "Prior release resolution must precede bootstrap handling",
  );
  const updaterMain = updaterHarness.slice(
    updaterHarness.indexOf("export async function main()"),
  );
  const checksumIndex = updaterMain.indexOf("validateChecksumEntry(");
  const attestationIndex = updaterMain.indexOf('"attestation",');
  const priorTrustIndex = updaterMain.indexOf("verifyTrustedApp(");
  const hookIndex = updaterMain.indexOf("containsUpdaterE2EHook(");
  const launchIndex = updaterMain.indexOf("await launchScenario(");
  assert(
    checksumIndex < attestationIndex &&
      attestationIndex < priorTrustIndex &&
      priorTrustIndex < hookIndex &&
      hookIndex < launchIndex,
    "Checksum, attestation, strict trust, and hook eligibility must all precede launch",
  );
  const mainProcess = readFileSync(
    join(repositoryRoot, "src", "main", "main.ts"),
    "utf8",
  );
  assert.match(
    mainProcess,
    /MESSENGER_UPDATE_E2E_INSTALL[\s\S]*?autoUpdater\.quitAndInstall\(process\.platform === "win32", true\)/,
  );
  assert.match(mainProcess, /updater-e2e-marker\.json/);
  assert.match(mainProcess, /updated-runtime-started/);
  assert.match(mainProcess, /manual-runtime-started/);
  assert.match(mainProcess, /MESSENGER_UPDATE_E2E_APP_DATA_ROOT/);
  assert.match(mainProcess, /path\.relative\(path\.resolve\(tmpdir\(\)\), resolved\)/);
  assert.doesNotMatch(mainProcess, /io\.github\.apotenza92\.messenger/);

  const nonmacWorkflow = readFileSync(
    join(workflowDirectory, "nonmac-updater-audit.yml"),
    "utf8",
  );
  for (const target of [
    "win32-arm64",
    "win32-x64",
    "linux-arm64",
    "linux-x64",
  ]) {
    assert.match(
      nonmacWorkflow,
      new RegExp(`- ${target.replace("-", "\\-")}`),
      `Native updater audit must retain ${target}`,
    );
  }
  assert(
    nonmacWorkflow.includes(
      '[[ "$PREVIOUS_VERSION" =~ ^[0-9]+\\.[0-9]+\\.[0-9]+(-beta\\.[1-9][0-9]*)?$ ]]',
    ),
    "Beta updater audits must accept either a stable or beta predecessor",
  );
  assert.match(nonmacWorkflow, /windows-11-arm/);
  assert.match(nonmacWorkflow, /windows-2025/);
  assert.match(nonmacWorkflow, /ubuntu-24\.04-arm/);
  assert.match(nonmacWorkflow, /ubuntu-24\.04/);
  assert.match(nonmacWorkflow, /Create disposable loopback-only TUF trust/);
  assert.match(
    nonmacWorkflow,
    /Download checksum-sealed published predecessor/,
  );
  assert.match(nonmacWorkflow, /releases\/download\/v\$PREVIOUS_VERSION/);
  assert.match(nonmacWorkflow, /SHA256SUMS/);
  assert.match(nonmacWorkflow, /actions\/download-artifact@/);
  assert.match(nonmacWorkflow, /inputs\.candidate_build_artifact != ''/);
  assert.match(nonmacWorkflow, /inputs\.candidate_build_artifact == ''/);
  assert.match(nonmacWorkflow, /candidate_build_artifact:/);
  assert.doesNotMatch(nonmacWorkflow, /npm pkg set "version=\$PREVIOUS_VERSION"/);
  assert.match(nonmacWorkflow, /test-nonmac-update\.cjs/);
  // Stable releases build each branded variant in its own parallel job rather
  // than building the beta-branded copy after the stable one.
  assert.match(
    workflow,
    /build_variants=\$\{JSON\.stringify\(stable \? \['stable', 'beta'\] : \['beta'\]\)\}/,
  );
  assert.doesNotMatch(workflow, /Build beta-channel artifacts for stable release/);
  assert.doesNotMatch(jobSource(workflow, "build-macos"), /--channel beta/);
  for (const job of ["build-macos", "build-windows", "build-linux"]) {
    const source = jobSource(workflow, job);
    assert.match(
      source,
      /variant:\s*\$\{\{ fromJSON\(needs\.validate-release\.outputs\.build_variants\) \}\}/,
      `${job} must build one branded variant per job`,
    );
    assert.match(source, /-\$\{\{ matrix\.arch \}\}-\$\{\{ matrix\.variant \}\}/);
  }
  for (const job of ["build-windows", "build-linux"]) {
    assert.match(
      jobSource(workflow, job),
      /FORCE_BETA_BUILD:\s*\$\{\{ matrix\.variant == 'beta' && 'true' \|\| 'false' \}\}/,
    );
  }
  for (const job of ["assemble-macos", "assemble-windows", "assemble-linux"]) {
    assert.match(
      jobSource(workflow, job),
      /node scripts\/merge-release-variants\.mjs/,
      `${job} must join variants without letting one overwrite another`,
    );
  }
  assert.match(
    jobSource(workflow, "build-windows"),
    /-Variant "\$\{\{ matrix\.variant \}\}"/,
  );
  assert.match(
    jobSource(workflow, "release"),
    /needs:[\s\S]*?assemble-linux/,
  );
  const linuxAssembly = jobSource(workflow, "assemble-linux");
  assert.match(
    linuxAssembly,
    /if: needs\.validate-release\.outputs\.channel == 'beta'\s+uses: actions\/download-artifact@[^\n]+\s+with:\s+name: (linux-input-\$\{\{ matrix\.arch \}\}-beta)\s+path: linux-variants\/\1\s/,
    "A single Linux beta download needs an explicit variant directory",
  );
  assert.match(
    linuxAssembly,
    /if: needs\.validate-release\.outputs\.channel == 'stable'\s+uses: actions\/download-artifact@[^\n]+\s+with:\s+path: linux-variants\s+pattern: linux-input-\$\{\{ matrix\.arch \}\}-\*/,
    "Stable Linux releases need both branded inputs",
  );
  const windowsBuildJob = jobSource(workflow, "build-windows");
  assert.match(windowsBuildJob, /Save updater candidate app archive/);
  assert.match(
    windowsBuildJob,
    /name: Save updater candidate app archive\s+if: matrix\.variant == needs\.validate-release\.outputs\.channel/,
  );
  assert.match(windowsBuildJob, /release\/updater-app\.asar/);
  assert.match(windowsBuildJob, /release\/\*\.asar/);
  assert.match(workflow, /name:\s*macos-input-\$\{\{ matrix\.arch \}\}/);
  assert.match(workflow, /pattern:\s*macos-input-\*/);
  assert.doesNotMatch(workflow, /ci-macos-input-/);
  assert.doesNotMatch(
    jobSource(workflow, "release"),
    /needs:[\s\S]*?(?:nonmac|macos)-updater-e2e/,
    "Routine publication must not wait for N-1 updater qualification",
  );
  const nonmacHarness = readFileSync(
    join(repositoryRoot, "scripts", "test-nonmac-update.cjs"),
    "utf8",
  );
  for (const scenario of ["corrupt-target", "wrong-signature", "valid"]) {
    assert.match(nonmacHarness, new RegExp(`"${scenario}"`));
  }
  assert.match(nonmacHarness, /installedVersion\(executable\) === candidateVersion/);
  assert.match(nonmacHarness, /digest\(candidateAppAsar\)/);
  assert.match(nonmacHarness, /digest\(previousArtifact\) === expectedDigest/);
  assert.match(nonmacHarness, /Updater did not preserve the user-data marker/);
  assert.match(nonmacHarness, /readFileSync\(resultPath,\s*"utf8"\)/);
  assert.doesNotMatch(nonmacHarness, /\$\{resultPath\}\.jsonl/);
  assert.match(nonmacHarness, /\$\{mode\}-runtime\.log/);
  assert.match(
    nonmacHarness,
    /--user-data-dir=\$\{userDataDirectory\}/,
    "Windows updater scenarios must use separate Electron profiles",
  );
  assert.match(
    nonmacHarness,
    /MESSENGER_UPDATE_E2E_APP_DATA_ROOT: scenarioRoot/,
    "Native updater scenarios must use separate app data roots",
  );
  assert.match(
    nonmacHarness,
    /windowsKnownFolder\("ApplicationData"\)/,
    "Published Windows baselines must use the actual OS roaming profile",
  );
  assert.match(nonmacHarness, /\.updater-audit-backup-/);
  assert.match(
    nonmacHarness,
    /fs\.renameSync\(priorUserDataBackup, userDataDirectory\)/,
    "Published Windows migration must restore a pre-existing runner profile",
  );
  assert.match(nonmacHarness, /published-migration-runtime\.log/);
  assert.match(nonmacHarness, /published-migration-events\.jsonl/);
  assert.match(nonmacHarness, /stopWindowsProcesses\(observedPids\)/);
  assert.match(
    nonmacHarness,
    /detached: process\.platform === "linux"/,
    "Linux updater processes must use an owned process group",
  );
  assert.match(
    nonmacHarness,
    /process\.kill\(-child\.pid, "SIGKILL"\)|stopProcessGroup\("SIGKILL"\)/,
    "Linux updater cleanup must terminate child processes before replacement",
  );
  assert.match(nonmacHarness, /await uninstallWindowsPackage\(installDirectory, productName\)/);
  assert.match(
    nonmacHarness,
    /Windows uninstall left install directory/,
    "Windows native updater evidence must fail if uninstall leaves the app installed",
  );
  assert.match(
    nonmacHarness,
    /Uninstall: synthetic and published-baseline installs completed and removed their install directories/,
  );
  assert.match(nonmacHarness, /testPublishedBaselineMigration/);
  assert.match(
    nonmacHarness,
    /Published baseline did not use expected user-data directory/,
  );
  assert.match(nonmacHarness, /fs\.mkdirSync\(isolatedAppDataRoot/);
  assert.match(nonmacHarness, /fs\.mkdirSync\(localAppDataRoot/);
  assert.match(nonmacHarness, /published-baseline-layout\.txt/);
  assert.match(
    nonmacHarness,
    /Published baseline migration: native launch, replacement, relaunch, and retained user data passed/,
  );
  assert.match(
    nonmacHarness,
    /started\.detail\?\.version !== candidateVersion/,
  );
  assert.match(
    nonmacHarness,
    /Candidate artifact: \$\{path\.basename\(candidateArtifact\)\}/,
  );
  assert.match(
    nonmacHarness,
    /Candidate SHA-256: \$\{digest\(candidateArtifact\)\}/,
  );
  assert.match(
    nonmacHarness,
    /Candidate bytes: \$\{fs\.statSync\(candidateArtifact\)\.size\}/,
  );
  assert.match(nonmacHarness, /removeDirectoryWithRetries\(temporary\)/);
  assert.match(
    nonmacHarness,
    /!primaryError && process\.platform !== "win32"/,
    "Windows cleanup locks must not mask a completed native updater audit",
  );
  assert.match(nonmacHarness, /if \(primaryError\) throw primaryError/);

  const refreshWorkflow = readFileSync(
    join(workflowDirectory, "tuf-metadata-refresh.yml"),
    "utf8",
  );
  assert.match(refreshWorkflow, /^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(refreshWorkflow, /^\s*schedule:/m);
  assert.match(refreshWorkflow, /environment:\s*update-signing/);
  assert.match(refreshWorkflow, /environment:\s*update-publication/);
  assert.match(refreshWorkflow, /--refresh-metadata/);

  const downloadPage = readFileSync(
    join(repositoryRoot, "docs", "index.html"),
    "utf8",
  );
  assert.match(
    downloadPage,
    /arm64:[\s\S]*?flatpak:\s*\{[\s\S]*?disabled:\s*true,[\s\S]*?available for x64 Linux only/,
  );

  const packageVerifier = readFileSync(
    join(repositoryRoot, "scripts", "verify-macos-package.mjs"),
    "utf8",
  );
  assert.doesNotMatch(packageVerifier, /\.map\(realpathSync\)/);
  assert.match(
    packageVerifier,
    /map\(\(bundlePath\) => realpathSync\(bundlePath\)\)/,
  );
  assert.match(
    packageVerifier,
    /map\(\(filePath\) => realpathSync\(filePath\)\)/,
  );
  assert.match(
    packageVerifier,
    /run\("otool", \["-l", "-m", machOPath\]\)/,
    "Mach-O minimum-version inspection must disable archive(member) parsing",
  );
  assert.match(
    packageVerifier,
    /run\("node", \["scripts\/test-icon-assets\.js", appPath\]/,
    "Final signed packages must verify the compiled Icon Composer asset catalog",
  );

  const maintainedReleaseSources = [
    ".github/workflows/release.yml",
    "electron-builder.config.js",
    "scripts/build-signed-macos.mjs",
    "scripts/notarize-macos.cjs",
    "scripts/verify-macos-package.mjs",
    "scripts/test-macos-updater-e2e.mjs",
  ]
    .map((fileName) => readFileSync(join(repositoryRoot, fileName), "utf8"))
    .join("\n");
  assert.doesNotMatch(
    maintainedReleaseSources,
    /APPLE_ID|APPLE_APP_SPECIFIC_PASSWORD|CSC_LINK|CSC_KEY_PASSWORD/,
    "Maintained release sources must not revive legacy Apple-ID or CSC_LINK signing",
  );
}

for (const test of [
  testContracts,
  testUpdaterHarnessMetadata,
  testLegacyUpdaterBaselines,
  testSigningValidation,
  testArchiveValidation,
  testLaunchEnvironmentAllowlist,
  testMetadataMerge,
  testMetadataAssembly,
  testWindowsInstallerAssembly,
  testReleaseVariantMerge,
  testPublicReleaseAssembly,
  testLegacyUpdaterBridge,
  testUpdaterTrustUtilities,
  testLinuxWrapperSymlinkBoundary,
  testBuilderContract,
  testWorkflowContract,
]) {
  await test();
  console.log(`✓ ${test.name}`);
}
console.log("✓ macOS release contract tests passed");
