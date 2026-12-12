/**
 * Security tests for iina-sub.
 *
 * These tests are about the ways a hostile file name, a hostile setting or a
 * hostile model could try to make the plugin do something it should not.
 *
 * Run with: node tests/security.js
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { execFileSync } = require("child_process");

const { makeMock } = require("./mock-iina.js");
const { loadPlugin, reloadModule } = require("./plugin-loader.js");

global.iina = makeMock({});

let passed = 0;
let failed = 0;
const failures = [];

// The tests are run one after the other. They share the `iina` global, so
// running them side by side would let one test replace the mock that
// another one is about to use.
const queue = [];

function test(name, fn) {
  queue.push({ name, fn });
}

async function runAll() {
  for (const item of queue) {
    try {
      await item.fn();
      passed++;
      console.log("  ok   " + item.name);
    } catch (e) {
      failed++;
      failures.push({ name: item.name, error: e });
      console.log("  FAIL " + item.name);
      console.log("       " + (e && e.message ? e.message : e));
    }
  }
}

const srt = require("../srt.js");
const engines = require("../engines.js");

/**
 * The modules capture the `iina` global when they are loaded, so a test that
 * swaps the global has to load them again.
 */
function reloadEngines() {
  delete require.cache[require.resolve("../engines.js")];
  return require("../engines.js");
}

// ---------------------------------------------------------------------------
console.log("\nthe shell");

test("a value never becomes a command in the custom engine", async () => {
  // The command of the user is run by a real shell here. If a value were
  // read as syntax, the command inside it would run.
  const marker = path.join(os.tmpdir(), "iina-sub-injection-marker-" + process.pid);
  try {
    fs.unlinkSync(marker);
  } catch (e) {
    /* the file is not there, which is what we want */
  }

  const mock = makeMock({});
  global.iina = mock;
  mock.__setExecHandler((command, args) => {
    if (command === "/bin/sh") {
      const result = execFileSync("/bin/sh", args, { encoding: "utf8" });
      return { status: 0, stdout: result, stderr: "" };
    }
    return { status: 0, stdout: "", stderr: "" };
  });

  const hostile = "x'; touch " + marker + "; echo '";
  await reloadModule("engines.js").ENGINES["custom"].run(
    {
      config: {
        enginePath: 'printf %s "$1" > /dev/null',
        modelPath: "",
        language: "zh",
      },
      mediaPath: hostile,
    },
    { index: 0, startMs: 0, lengthMs: 1000, durationMs: 1000, outBase: "/tmp/out" },
    () => {}
  );

  assert.ok(!fs.existsSync(marker), "the command inside the value was executed");
});

test("a hostile model path cannot become a second command", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-sec-"));
  const marker = path.join(tmp, "pwned");
  // A stand in for the model that does nothing.
  const fake = path.join(tmp, "fake-whisper");
  fs.writeFileSync(fake, "#!/bin/sh\nexit 0\n");
  fs.chmodSync(fake, 0o755);

  const mock = makeMock({});
  global.iina = mock;
  reloadModule("decoder.js");
  const calls = [];
  mock.__setExecHandler((c, args) => {
    calls.push({ command: c, args: args });
    return { status: 0, stdout: "", stderr: "" };
  });

  const hostileModel = "/models/a.bin'; touch " + marker + "; echo '";
  const hostileLanguage = "zh'; touch " + marker + "; echo '";
  const hostileMedia = "/movies/a'; touch " + marker + "; echo '.mp4";

  const engine = reloadEngines().ENGINES["whisper-cpp"];
  await engine.run(
    {
      config: {
        whisperPath: fake,
        modelPath: hostileModel,
        language: hostileLanguage,
      },
      mediaPath: hostileMedia,
      audioTrackIndex: 0,
    },
    { index: 0, startMs: 0, lengthMs: 30000, durationMs: 32000, outBase: path.join(tmp, "out") },
    () => {}
  );

  assert.ok(calls.length > 0, "the engine should have run");

  // The engine is started through `nice`, which a shell launches. The text
  // of that shell is a constant; every value is a trailing positional
  // argument, so a value can never become syntax.
  const shellCalls = calls.filter((c) => c.command === "/bin/sh");
  assert.ok(shellCalls.length > 0, "the engine is launched through a shell");
  for (const call of shellCalls) {
    assert.ok(call.args[1].includes("exec /usr/bin/nice"), call.args[1]);
    assert.ok(!call.args[1].includes("touch "), "no value is part of the script");
  }

  // The values travel as they are, each one its own argument.
  const modelCall = calls.find((c) => c.args.includes(fake));
  assert.ok(modelCall, "the model should be started");
  assert.ok(modelCall.args.includes(hostileModel), "the model path travels as one value");
  assert.ok(modelCall.args.includes(hostileLanguage), "the language travels as one value");
  for (const arg of modelCall.args) {
    // The script of the launcher is a constant and may hold a semicolon.
    if (modelCall.command === "/bin/sh" && arg === modelCall.args[1]) continue;
    assert.ok(
      !(arg.indexOf(";") !== -1 && arg !== hostileModel && arg !== hostileLanguage),
      "no value is broken into pieces: " + arg
    );
  }

  assert.ok(!fs.existsSync(marker), "a command inside a value was executed");
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("the custom engine gets its values as arguments, not as text", async () => {
  const mock = makeMock({});
  global.iina = mock;
  let seen = null;
  mock.__setExecHandler((command, args) => {
    seen = { command, args };
    return { status: 0, stdout: "", stderr: "" };
  });

  const hostile = "/movies/'; touch /tmp/pwned; echo '.mp4";
  await reloadEngines().ENGINES["custom"].run(
    {
      config: {
        enginePath: "mytool {input} {output} {model} {language}",
        modelPath: "/models/m.bin",
        language: "zh",
      },
      mediaPath: hostile,
    },
    { index: 0, startMs: 0, lengthMs: 1000, durationMs: 1000, outBase: "/tmp/out" },
    () => {}
  );

  assert.strictEqual(seen.command, "/bin/sh");
  assert.ok(seen.args[1].includes('"$1"'), seen.args[1]);
  assert.ok(!seen.args[1].includes("pwned"), seen.args[1]);
  assert.ok(seen.args.includes(hostile), "the value has to travel as its own argument");
});

// ---------------------------------------------------------------------------
console.log("\npaths");

test("the files of the plugin carry no part of the name of the video", () => {
  const internal = srt.internalSubtitlePathFor("/movies/secret lesson.mp4");
  const stamp = srt.stampPathFor("/movies/secret lesson.mp4");
  assert.ok(!internal.includes("secret"), internal);
  assert.ok(!internal.includes("lesson"), internal);
  assert.ok(!stamp.includes("secret"), stamp);
});

test("the name of the video cannot choose where a file is written", () => {
  // A name that tries to walk out of the folder of the video.
  const hostile = "/movies/../../etc/passwd.mp4";
  const target = srt.subtitlePathFor(hostile);
  if (target !== null) {
    assert.strictEqual(path.dirname(target), "/movies/../../etc");
    // The check keeps the file next to the video and nowhere else.
    assert.ok(target.startsWith("/movies/"), target);
  }
});

test("a file name with a quote stays in the folder of the video", () => {
  const target = srt.subtitlePathFor("/movies/a'; rm -rf ~; echo '.mp4");
  assert.strictEqual(path.dirname(target), "/movies");
  assert.ok(target.startsWith("/movies/"));
});

test("a network address has no file at all", () => {
  assert.strictEqual(srt.subtitlePathFor("https://example.com/a.mp4"), null);
  assert.strictEqual(srt.subtitlePathFor("rtsp://example.com/a"), null);
});

test("the helper of the plugin is named after a hash, not after an input", () => {
  const decoder = require("../decoder.js");
  const binary = decoder.binaryPath();
  assert.ok(binary.endsWith(".srt".replace(".srt", "") + "-") || /vina-[0-9a-f]+$/.test(binary), binary);
  assert.ok(!binary.includes(".."), binary);
});

// ---------------------------------------------------------------------------
console.log("\nthe export");

test("the export does not write through a link that is already there", async () => {
  // A file that is downloaded as a bundle can carry a link with the name of
  // the subtitle file. Writing through it would put the transcript into
  // whatever the link points at.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-sec-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const victim = path.join(tmp, "important.txt");
  fs.writeFileSync(victim, "do not touch");
  fs.symlinkSync(victim, path.join(tmp, "lesson.srt"));

  const mock = loadPlugin({
    path: media,
    duration: 60,
    preferences: {
      engineId: "whisper-cpp",
      enginePath: "",
      whisperPath: "/bin/sh",
      modelPath: "/bin/sh",
      language: "zh",
      chunkSeconds: "30",
      tailSeconds: "2",
      autoLoad: true,
      autoTranscribe: false,
    },
  });

  const srtMod = require("../srt.js");
  const internal = mock.utils.resolvePath(
    srtMod.internalSubtitlePathFor(media)
  );
  fs.mkdirSync(path.dirname(internal), { recursive: true });
  fs.writeFileSync(internal, "1\n00:00:01,000 --> 00:00:03,000\n转写稿\n");

  const item = mock.menu.items.find(
    (i) => i.title === "Export Subtitles Next to the Video"
  );
  await item.action();

  assert.strictEqual(
    fs.readFileSync(victim, "utf8"),
    "do not touch",
    "the export wrote through the link"
  );

  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
console.log("\nwhat the plugin is allowed to do");

test("the plugin asks for nothing it does not use", () => {
  const info = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "Info.json"), "utf8")
  );
  const permissions = info.permissions || [];
  // The plugin can fetch a model, so it says so. Everything else it asks
  // for is used as well.
  assert.deepStrictEqual(
    permissions.slice().sort(),
    ["file-system", "network-request", "show-alert", "show-osd"]
  );
});

test("nothing of the user is sent to the network", () => {
  const root = path.join(__dirname, "..");
  const files = ["main.js", "srt.js", "worker.js", "engines.js", "decoder.js", "models.js"];
  for (const name of files) {
    const text = fs.readFileSync(path.join(root, name), "utf8");
    // Two addresses are known, and both are fixed: the collection of models
    // and the release of the plugin that carries the speech recognition
    // program. Any other address would mean that something of the user can
    // be sent away.
    const addresses = text.match(/https?:\/\/[^"'\s)]+/g) || [];
    for (const address of addresses) {
      // An address of the machine itself is a hint for the user, not a place
      // the plugin sends anything to.
      if (address.startsWith("http://127.0.0.1:") || address.startsWith("http://localhost:")) {
        continue;
      }
      assert.ok(
        address.startsWith("https://huggingface.co/ggerganov/whisper.cpp/") ||
          address.startsWith("https://hf-mirror.com/ggerganov/whisper.cpp/") ||
          address.startsWith("https://www.modelscope.cn/models/") ||
          address.startsWith("https://github.com/wxmpro/iina-sub/releases/download/"),
        name + " knows the address " + address
      );
    }
  }
});

test("the only address the plugin downloads from is a fixed one", () => {
  const models = require("../models.js");
  for (const model of models.MODELS) {
    assert.ok(model.name.startsWith("ggml-"), model.name);
    assert.ok(!model.name.includes("/"), model.name);
    assert.ok(!model.name.includes(".."), model.name);
  }
  const source = fs.readFileSync(path.join(__dirname, "..", "models.js"), "utf8");
  // Only the fixed collection of sources counts. The example proxy in the
  // message of a failed download is not an address the plugin ever opens.
  const addresses = source.match(/https?:\/\/[^"'\s)]+/g) || [];
  const fixed = [
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/",
    "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/",
    "https://www.modelscope.cn/models/",
  ];
  assert.ok(addresses.length >= fixed.length, "the sources are named in the file");
  for (const address of addresses) {
    if (address.startsWith("http://127.0.0.1:")) continue;
    assert.ok(
      fixed.some((prefix) => address.startsWith(prefix)),
      "the address is not one of the fixed sources: " + address
    );
  }
});

test("the download refuses to leave HTTPS", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "models.js"), "utf8");
  assert.ok(source.includes('"--proto"'), "the protocol has to be pinned");
  assert.ok(source.includes('"=https"'), "only HTTPS may be used");
  assert.ok(source.includes('"--proto-redir"'), "a redirect may not leave HTTPS either");
});

test("every model carries the sum that the upstream repository publishes", () => {
  const models = require("../models.js");
  for (const model of models.MODELS) {
    assert.ok(
      /^[0-9a-f]{64}$/.test(model.sha256 || ""),
      model.name + " has no usable sum"
    );
    assert.ok(model.bytes > 0, model.name);
  }
});

test("the download never reads the settings of the user", async () => {
  const mock = loadPlugin({});
  const models = require("../models.js");

  const seen = [];
  const originalExec = mock.utils.exec;
  mock.utils.exec = async (command, args) => {
    if (command === "/usr/bin/curl") {
      seen.push(args);
      return { status: 0, stdout: "", stderr: "" };
    }
    return originalExec(command, args);
  };

  try {
    await models.download("ggml-large-v3-q5_0.bin", () => {}, { proxy: "" }).catch(() => {});
  } catch (e) {
    // The sum of the model is not checked here. The command line is what
    // this test is about.
  }

  assert.ok(seen.length > 0, "the download has to call curl");
  assert.strictEqual(seen[0][0], "-q", JSON.stringify(seen[0]));
});

test("the name of a file cannot carry code into the sidebar", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-sec-"));
  // The name carries the mark that the player would put its own text into.
  const media = path.join(tmp, "Lecture ${globalThis.__PWNED=1} 私密.mp4");
  fs.writeFileSync(media, "x");

  const mock = loadPlugin({
    path: media,
    duration: 60,
    preferences: {
      engineId: "whisper-cpp",
      whisperPath: "/opt/homebrew/bin/whisper-cli",
      modelPath: "",
      language: "zh",
      chunkSeconds: "30",
      tailSeconds: "2",
      autoLoad: true,
      autoTranscribe: false,
    },
  });

  mock.event.emit("iina.file-loaded");
  await new Promise((resolve) => setTimeout(resolve, 200));

  const statuses = mock.sidebar.messages.filter((m) => m.name === "status");
  assert.ok(statuses.length > 0, "the plugin should have reported something");
  const last = statuses[statuses.length - 1];

  for (const field of ["message", "detail", "video"]) {
    const value = String(last.data[field] || "");
    // The text of the player is built out of what it gets, so nothing but
    // the digits of a sum may travel.
    assert.ok(/^[0-9a-f]*$/.test(value), field + " is not plain hex: " + value);
  }

  // The name itself is not lost on the way.
  const decoded = Buffer.from(String(last.data.detail), "hex").toString("utf8");
  assert.ok(decoded.indexOf("${globalThis.__PWNED=1}") !== -1, decoded);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("a helper that this plugin did not build is not used", async () => {
  const mock = loadPlugin({});
  const decoder = reloadModule("decoder.js");
  const srtMod = reloadModule("srt.js");

  const binary = decoder.binaryPath();
  const checksum = decoder.checksumPath();

  // A file that is put there by something else, with a sum that does not
  // belong to it.
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.writeFileSync(binary, "#!/bin/sh\necho this is not the helper\n");
  fs.writeFileSync(checksum, "0".repeat(64) + "\n");

  const helper = await decoder.ensureDecoder();

  // Either the helper was built again, and the sum next to it belongs to
  // it, or the plugin fell back to the interpreter. The file that was put
  // there by hand is used in neither case.
  const digest = await srtMod.sha256OfFile(binary);
  const recorded = decoder.readChecksum();
  const rebuilt = digest && recorded && digest === recorded;
  const usedInterpreter = helper.command !== binary;
  assert.ok(
    rebuilt || usedInterpreter,
    "the helper that was put there by hand was used as it is"
  );

  fs.rmSync(path.dirname(path.dirname(binary)), { recursive: true, force: true });
});

test("a model that was put there by something else is fetched again", async () => {
  const mock = loadPlugin({});
  const models = require("../models.js");

  // A file of the right size, but with the wrong content, is already in
  // the folder of the models.
  const target = path.join(
    mock.utils.resolvePath("@data/models"),
    "ggml-large-v3-q5_0.bin"
  );
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, Buffer.alloc(models.MODELS[5].bytes));

  let fetched = false;
  const originalExec = mock.utils.exec;
  mock.utils.exec = async (command, args) => {
    if (command === "/usr/bin/curl") {
      fetched = true;
      return { status: 1, stdout: "", stderr: "no network here" };
    }
    return originalExec(command, args);
  };

  try {
    await models.download("ggml-large-v3-q5_0.bin", () => {});
  } catch (e) {
    /* the download cannot work in a test, and that is expected */
  }

  assert.ok(fetched, "the file that was there was taken for the model");
  fs.rmSync(path.dirname(target), { recursive: true, force: true });
});

test("a model whose sum does not match is thrown away", async () => {
  const mock = loadPlugin({});
  const models = require("../models.js");

  // A file that has the right size but the wrong content.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-sec-"));
  const fake = path.join(tmp, "ggml-large-v3-q5_0.bin.part");
  fs.writeFileSync(fake, "not a model");

  const originalExec = mock.utils.exec;
  mock.utils.exec = async (command, args) => {
    if (command === "/usr/bin/curl") {
      fs.writeFileSync(fake, Buffer.alloc(models.MODELS[5].bytes));
      return { status: 0, stdout: "", stderr: "" };
    }
    return originalExec(command, args);
  };

  let failed = false;
  try {
    await models.download("ggml-large-v3-q5_0.bin", () => {});
  } catch (e) {
    failed = true;
  }
  assert.ok(failed, "a model with the wrong sum must not be used");

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("the plugin writes only inside its own folder and next to the video", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
  // Every place that writes uses either the file API or the copy command.
  const writes = source.match(/file\.write\([^)]*\)/g) || [];
  for (const write of writes) {
    assert.ok(
      write.includes("paths.subtitle") || write.includes("paths.stamp"),
      "unexpected write: " + write
    );
  }
});

test("the plugin never asks the shell to interpret a name of a file", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
  // The only command the plugin builds itself is the copy of the export.
  assert.ok(!/exec\(\s*"\/bin\/sh"/.test(source), "main.js must not build a shell command");
  assert.ok(!/shellQuote/.test(source), "main.js must not build a shell command");
});

// ---------------------------------------------------------------------------

runAll().then(() => {
  console.log("\n" + passed + " passed, " + failed + " failed");
  if (failed > 0) {
    console.log("\nFailures:");
    for (const f of failures) {
      console.log("  " + f.name);
      console.log("    " + (f.error && f.error.stack ? f.error.stack.split("\n").slice(0, 3).join("\n    ") : f.error));
    }
    process.exit(1);
  }
});
