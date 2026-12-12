/**
 * Tests for iina-sub.
 *
 * Run with: node tests/run.js
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

const { makeMock } = require("./mock-iina.js");
const { loadPlugin, reloadModule } = require("./plugin-loader.js");

// The plugin modules read the `iina` global at load time, so a mock has to
// exist before anything is required.
global.iina = makeMock({});

let passed = 0;
let failed = 0;
const failures = [];

// The tests are run one after the other. They share the `iina` global and
// the module cache, so running them side by side would let one test replace
// the mock that another one is about to use.
const queue = [];

function test(name, fn) {
  queue.push({ name, fn, isAsync: false });
}

function asyncTest(name, fn) {
  queue.push({ name, fn, isAsync: true });
}

async function runAll() {
  for (const item of queue) {
    try {
      if (item.isAsync) {
        await item.fn();
      } else {
        item.fn();
      }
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

// ---------------------------------------------------------------------------
// Unit tests for the pure helpers
// ---------------------------------------------------------------------------

console.log("\nsrt.js");

const srt = require("../srt.js");

test("parses a SubRip timestamp", () => {
  assert.strictEqual(srt.parseTimestamp("00:00:01,234"), 1234);
  assert.strictEqual(srt.parseTimestamp("01:02:03,004"), 3723004);
  assert.strictEqual(srt.parseTimestamp("00:00:01.234"), 1234);
  assert.strictEqual(srt.parseTimestamp("nonsense"), -1);
});

test("formats a SubRip timestamp", () => {
  assert.strictEqual(srt.formatTimestamp(0), "00:00:00,000");
  assert.strictEqual(srt.formatTimestamp(1234), "00:00:01,234");
  assert.strictEqual(srt.formatTimestamp(3723004), "01:02:03,004");
});

test("parses an SRT document into cues", () => {
  const cues = srt.parseSrt(
    "1\n00:00:01,000 --> 00:00:03,500\n第一句\n\n" +
      "2\n00:00:04,000 --> 00:00:06,000\n第二句\n"
  );
  assert.strictEqual(cues.length, 2);
  assert.strictEqual(cues[0].start, 1000);
  assert.strictEqual(cues[0].end, 3500);
  assert.strictEqual(cues[0].text, "第一句");
  assert.strictEqual(cues[1].text, "第二句");
});

test("skips malformed blocks instead of failing", () => {
  const cues = srt.parseSrt("garbage\n\n1\n00:00:01,000 --> 00:00:02,000\n好的\n");
  assert.strictEqual(cues.length, 1);
  assert.strictEqual(cues[0].text, "好的");
});

test("renders cues back into a valid SRT document", () => {
  const rendered = srt.renderSrt([
    { start: 1000, end: 3000, text: "甲" },
    { start: 4000, end: 5000, text: "乙" },
  ]);
  assert.ok(rendered.includes("00:00:01,000 --> 00:00:03,000"));
  assert.ok(rendered.includes("00:00:04,000 --> 00:00:05,000"));
});

test("a rendered document can be parsed again", () => {
  const original = [
    { start: 1000, end: 3000, text: "甲" },
    { start: 4000, end: 5000, text: "乙" },
  ];
  const round = srt.parseSrt(srt.renderSrt(original));
  assert.strictEqual(round.length, 2);
  assert.strictEqual(round[0].text, "甲");
  assert.strictEqual(round[1].end, 5000);
});

test("never emits overlapping cues", () => {
  const rendered = srt.renderSrt([
    { start: 1000, end: 5000, text: "甲" },
    { start: 2000, end: 3000, text: "乙" },
  ]);
  const cues = srt.parseSrt(rendered);
  for (let i = 1; i < cues.length; i++) {
    assert.ok(
      cues[i].start >= cues[i - 1].end,
      "cue " + i + " starts before the previous one ends"
    );
  }
});

test("sorts cues by start time", () => {
  const rendered = srt.renderSrt([
    { start: 9000, end: 9500, text: "后" },
    { start: 1000, end: 1500, text: "前" },
  ]);
  assert.ok(rendered.indexOf("前") < rendered.indexOf("后"));
});

test("drops empty cues", () => {
  const rendered = srt.renderSrt([
    { start: 1000, end: 3000, text: "" },
    { start: 4000, end: 5000, text: "有效" },
  ]);
  assert.strictEqual(srt.parseSrt(rendered).length, 1);
});

test("the fingerprint is stable and sensitive", () => {
  const a = srt.fingerprint(["path", 100, 200, "model"]);
  const b = srt.fingerprint(["path", 100, 200, "model"]);
  const c = srt.fingerprint(["path", 100, 201, "model"]);
  assert.strictEqual(a, b);
  assert.notStrictEqual(a, c);
});

test("the exported subtitle keeps the name of the video", () => {  assert.strictEqual(
    srt.subtitlePathFor("/movies/lesson.mp4"),
    "/movies/lesson.srt"
  );
});

test("the exported subtitle stays in the folder of the video", () => {
  const target = srt.subtitlePathFor("/movies/2022_11_02-ch03 情境决策论.mp4");
  assert.strictEqual(target, "/movies/2022_11_02-ch03 情境决策论.srt");
  assert.strictEqual(path.dirname(target), "/movies");
});

test("a network address has no subtitle file", () => {
  assert.strictEqual(srt.subtitlePathFor("https://example.com/a.mp4"), null);
});

test("a dot in the name of the folder is not the extension of the file", () => {
  // The name of the folder may hold a dot of its own. The file inside it
  // still gets a subtitle file right next to it.
  const target = srt.subtitlePathFor("/movies/Season 2.5/lesson");
  assert.strictEqual(target, "/movies/Season 2.5/lesson.srt");
  assert.strictEqual(path.dirname(target), "/movies/Season 2.5");
});

test("a file without an extension gets a subtitle file", () => {
  assert.strictEqual(srt.subtitlePathFor("/movies/noext"), "/movies/noext.srt");
  assert.strictEqual(srt.subtitlePathFor("/movies/.hidden.mp4"), "/movies/.hidden.srt");
});

test("the internal paths carry no part of the file name", () => {
  const internal = srt.internalSubtitlePathFor("/movies/secret lesson.mp4");
  const stamp = srt.stampPathFor("/movies/secret lesson.mp4");
  assert.ok(!internal.includes("secret"), internal);
  assert.ok(!internal.includes("lesson"), internal);
  assert.ok(!stamp.includes("secret"), stamp);
  assert.ok(internal.endsWith(".srt"));
  assert.ok(stamp.endsWith(".fp"));
});

test("the internal paths of two files never collide", () => {
  const a = srt.internalSubtitlePathFor("/movies/a.mp4");
  const b = srt.internalSubtitlePathFor("/movies/b.mp4");
  assert.notStrictEqual(a, b);
});

// ---------------------------------------------------------------------------
// worker.js
// ---------------------------------------------------------------------------

console.log("\nworker.js");

const worker = require("../worker.js");

test("plans chunks that cover the whole file", () => {
  const chunks = worker.planChunks(70000, 30, 2);
  assert.strictEqual(chunks.length, 3);
  assert.strictEqual(chunks[0].startMs, 0);
  assert.strictEqual(chunks[1].startMs, 30000);
  assert.strictEqual(chunks[2].startMs, 60000);
});

test("the last chunk is shortened to the end of the file", () => {
  const chunks = worker.planChunks(70000, 30, 2);
  assert.strictEqual(chunks[2].lengthMs, 10000);
});

test("every chunk carries a tail of extra audio", () => {
  const chunks = worker.planChunks(70000, 30, 2);
  assert.strictEqual(chunks[0].durationMs, 32000);
  // The tail never runs past the end of the file.
  assert.strictEqual(chunks[2].durationMs, 10000);
});

test("an unknown duration produces no chunks", () => {
  assert.strictEqual(worker.planChunks(0, 30, 2).length, 0);
});

test("the chunk output lives in the plugin folder and carries no extension", () => {
  const base = worker.chunkOutputBase("/movies/a.mp4", { index: 3 });
  assert.ok(base.includes("@data/chunks") || base.includes("/chunks/"), base);
  assert.ok(!base.endsWith(".srt"), base);
  // The name of the file is not part of the path.
  assert.ok(!base.includes("a.mp4"), base);
});

test("the chunks of two files never share a name", () => {
  const first = worker.chunkOutputBase("/movies/a.mp4", { index: 0 });
  const second = worker.chunkOutputBase("/movies/b.mp4", { index: 0 });
  assert.notStrictEqual(first, second);
});

asyncTest("a file that the system has not indexed has no duration", async () => {
  const mock = makeMock({ metadataDuration: "(null)" });
  global.iina = mock;
  const workerMod = reloadModule("worker.js");
  const duration = await workerMod.probeDuration("/tmp/not-indexed.mp4");
  assert.strictEqual(duration, 0, "an unknown length must not become a number");
});

asyncTest("the length is taken from the decoder when the index does not know it", async () => {
  const mock = makeMock({ metadataDuration: "(null)" });
  global.iina = mock;
  const decoderStub = {
    ensureDecoder: async () => ({ command: "/data/bin/vina", args: [], compiled: true }),
    durationOf: async () => 180000,
    prepareDecoder: () => Promise.resolve(null),
  };
  // The stub has to be in place before the worker is loaded, because the
  // worker loads the decoder while it is read.
  const decoderPath = require.resolve("../decoder.js");
  delete require.cache[decoderPath];
  require.cache[decoderPath] = {
    id: decoderPath,
    filename: decoderPath,
    loaded: true,
    exports: decoderStub,
  };
  const workerMod = reloadModule("worker.js");
  const duration = await workerMod.durationOf("/tmp/not-indexed.mp4", 0);
  assert.strictEqual(duration, 180000);

  // The stand in is taken out of the way again, so that the modules that
  // are loaded later get the real one.
  delete require.cache[decoderPath];
});

asyncTest("the length the player knows is used straight away", async () => {
  const mock = makeMock({ metadataDuration: "(null)" });
  global.iina = mock;
  const workerMod = reloadModule("worker.js");
  const duration = await workerMod.durationOf("/tmp/whatever.mp4", 42000);
  assert.strictEqual(duration, 42000);
});

asyncTest("the cues of the tail are dropped and the rest is clamped", async () => {
  const engine = {
    async run(context, chunk) {
      return [
        { start: 1000, end: 2000, text: "在范围内" },
        { start: 30500, end: 31000, text: "落在尾巴里" },
        { start: 20000, end: 40000, text: "越过边界" },
      ];
    },
  };
  const chunk = { index: 0, startMs: 60000, lengthMs: 30000, durationMs: 32000 };
  const cues = await worker.transcribeChunk({}, engine, chunk, () => {});
  assert.strictEqual(cues.length, 2);
  assert.strictEqual(cues[0].start, 61000);
  assert.strictEqual(cues[0].end, 62000);
  // The second cue is clamped to the end of the chunk.
  assert.strictEqual(cues[1].end, 90000);
});

// ---------------------------------------------------------------------------
// engines.js
// ---------------------------------------------------------------------------

console.log("\nengines.js");

const engines = require("../engines.js");

function reloadEngines() {
  return reloadModule("engines.js");
}

asyncTest("a hostile name cannot become a command in the custom engine", async () => {
  const mock = makeMock({});
  global.iina = mock;

  const marker = path.join(os.tmpdir(), "iina-sub-marker-" + process.pid);
  try {
    fs.unlinkSync(marker);
  } catch (e) {
    /* the file is not there, which is what we want */
  }

  // The command of the user is run by a real shell here, so the name of the
  // video has to reach it as a value and never as syntax.
  mock.__setExecHandler((command, args) => {
    if (command === "/bin/sh") {
      const result = require("child_process").spawnSync(command, args, {
        encoding: "utf8",
      });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    }
    return { status: 0, stdout: "", stderr: "" };
  });

  const hostile = "/movies/x'; touch " + marker + "; echo '.mp4";
  await reloadEngines().ENGINES["custom"].run(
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

  assert.ok(!fs.existsSync(marker), "the name of the video was read as a command");

  try {
    fs.unlinkSync(marker);
  } catch (e) {
    /* nothing to clean up */
  }
});

asyncTest("the custom engine hands its values over as arguments", async () => {
  const mock = makeMock({});
  global.iina = mock;
  let seen = null;
  mock.__setExecHandler((command, args) => {
    seen = { command, args };
    return { status: 0, stdout: "", stderr: "" };
  });

  const engine = reloadEngines().ENGINES["custom"];
  const mediaPath = "/movies/evil'; touch /tmp/PWNED; echo '.mp4";
  await engine.run(
    {
      config: {
        enginePath: "mytool {input} {output} {model} {language}",
        modelPath: "/models/m.bin",
        language: "zh",
      },
      mediaPath,
    },
    { index: 0, startMs: 0, lengthMs: 1000, durationMs: 1000, outBase: "/tmp/out" },
    () => {}
  );

  assert.strictEqual(seen.command, "/bin/sh");
  assert.ok(seen.args[1].includes('"$1"'), seen.args[1]);
  // The value itself is never part of the command text.
  assert.ok(!seen.args[1].includes("PWNED"), seen.args[1]);
  // It travels as a separate argument instead.
  assert.ok(seen.args.includes(mediaPath), seen.args.join(" "));
});

asyncTest("the whisper engine passes the file name as one argument", async () => {
  const mock = makeMock({});
  global.iina = mock;
  // The decoder holds on to the player it was loaded with, so it is loaded
  // again with the one of this test.
  reloadModule("decoder.js");
  const seen = [];
  mock.__setExecHandler((command, args) => {
    seen.push({ command: command, args: args });
    return { status: 0, stdout: "", stderr: "" };
  });

  const engine = reloadEngines().ENGINES["whisper-cpp"];
  const cues = await engine.run(
    {
      config: {
        whisperPath: "/opt/homebrew/bin/whisper-cli",
        modelPath: "/models/large.bin",
        language: "zh",
      },
      mediaPath: "/movies/a.mp4",
      audioTrackIndex: 1,
    },
    { index: 0, startMs: 30000, lengthMs: 30000, durationMs: 32000, outBase: "/tmp/out" },
    () => {}
  );

  assert.strictEqual(cues.length, 0, "no file means no cues");

  // The decoder is started first, with the part of the file that the chunk
  // covers and the audio track to read.
  const decoderCall = seen.find((c) => c.args.includes("--wav"));
  assert.ok(decoderCall, "the decoder should be started");
  const decoderArgs = decoderCall.args;
  assert.ok(decoderArgs.includes("/movies/a.mp4"), decoderArgs.join(" "));
  assert.ok(decoderArgs.includes("1"), decoderArgs.join(" "));
  assert.ok(decoderArgs.includes("30"), decoderArgs.join(" "));
  assert.ok(decoderArgs.includes("32"), decoderArgs.join(" "));

  // The engine runs through `nice`, so the shell is the launcher. The text
  // of that shell is a constant; the program and its values are trailing
  // positional arguments.
  if (decoderCall.command === "/bin/sh") {
    assert.ok(decoderCall.args[1].includes("exec /usr/bin/nice"), decoderCall.args[1]);
    assert.ok(!decoderCall.args[1].includes("/movies/a.mp4"), "the name is not in the script");
  }

  // The model reads the file that the decoder wrote.
  const modelCall = seen.find((c) => c.args.includes("/opt/homebrew/bin/whisper-cli"));
  assert.ok(modelCall, "the model should be started");
  assert.ok(modelCall.args.includes("/models/large.bin"), modelCall.args.join(" "));
  assert.ok(!modelCall.args.includes("-"), "the model reads a file, not a stream");
  if (modelCall.command === "/bin/sh") {
    assert.ok(!modelCall.args[1].includes("/models/large.bin"), "the model path is not in the script");
  }
});

asyncTest("the whisper engine never asks a shell to read a file name", async () => {
  const mock = makeMock({});
  global.iina = mock;
  reloadModule("decoder.js");
  const seen = [];
  mock.__setExecHandler((command, args) => {
    seen.push({ command: command, args: args });
    return { status: 0, stdout: "", stderr: "" };
  });

  const engine = reloadEngines().ENGINES["whisper-cpp"];
  await engine.run(
    {
      config: {
        whisperPath: "/opt/homebrew/bin/whisper-cli",
        modelPath: "/models/large.bin",
        language: "zh",
      },
      mediaPath: "/movies/a'; touch /tmp/PWNED; echo '.mp4",
      audioTrackIndex: 0,
    },
    { index: 0, startMs: 0, lengthMs: 30000, durationMs: 32000, outBase: "/tmp/out" },
    () => {}
  );

  // The engine is launched through `nice`, which a shell starts. The script
  // of that shell is a constant: the name of the file is never part of it.
  const shellCalls = seen.filter((call) => call.command === "/bin/sh");
  assert.ok(shellCalls.length > 0, "the engine is launched through a shell");
  for (const call of shellCalls) {
    assert.ok(call.args[1].includes("exec /usr/bin/nice"), call.args[1]);
    assert.ok(!call.args[1].includes("PWNED"), "the name never reaches the script");
  }

  // The name of the file travels as one value.
  const decoderCall = seen.find((c) => c.args.includes("--wav"));
  assert.ok(decoderCall, "the decoder should be started");
  assert.ok(
    decoderCall.args.includes("/movies/a'; touch /tmp/PWNED; echo '.mp4"),
    "the name of the file travels as one value"
  );
});

// ---------------------------------------------------------------------------
// Integration tests against the plugin entry point
// ---------------------------------------------------------------------------

test("the settings page offers the engines as a choice that is remembered", () => {
  // The player only fills in and reads the fields that are marked, so a
  // drop down box would be ignored and the engine could never be changed.
  const page = fs.readFileSync(path.join(__dirname, "..", "pref.html"), "utf8");
  const radios = page.match(/<input[^>]*type="radio"[^>]*>/g) || [];
  const engines = radios.filter((tag) => tag.indexOf('name="engineId"') !== -1);
  assert.strictEqual(engines.length, 3, "the three engines need a button each");
  for (const tag of engines) {
    assert.ok(tag.indexOf('data-pref-key="engineId"') !== -1, tag);
  }
  assert.ok(page.indexOf("<select") === -1, "a drop down box is not remembered");
});

/**
 * A stand in for the parts of a web page that the player uses to keep the
 * settings of a plugin. It knows the input elements of a page and nothing
 * else.
 */
function fakeDom(html) {
  const inputs = [];
  const pattern = /<input\b([^>]*)>/g;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    const attributes = {};
    const attributePattern = /([a-zA-Z-]+)\s*=\s*"([^"]*)"/g;
    let attribute;
    while ((attribute = attributePattern.exec(match[1])) !== null) {
      attributes[attribute[1]] = attribute[2];
    }
    inputs.push({
      type: attributes.type || "text",
      name: attributes.name || "",
      value: attributes.value || "",
      checked: false,
      dataset: {
        prefKey: attributes["data-pref-key"] || "",
        type: attributes["data-type"] || "",
      },
      listeners: {},
      addEventListener(name, fn) {
        if (!this.listeners[name]) this.listeners[name] = [];
        this.listeners[name].push(fn);
      },
      fire(name) {
        for (const fn of this.listeners[name] || []) fn();
      },
    });
  }
  return {
    inputs: inputs,
    querySelectorAll(selector) {
      // The player only ever asks for the input elements that carry a key.
      if (selector.indexOf("[data-pref-key]") === -1) return [];
      return inputs.filter((input) => input.dataset.prefKey !== "");
    },
    getElementsByName(name) {
      return inputs.filter((input) => input.name === name);
    },
  };
}

test("the settings of the engine survive the round trip through the player", () => {
  // The player fills in the fields of the page and reads them back with the
  // script below, taken from the player itself. A page that does not fit
  // that script loses its settings without a word.
  const page = fs.readFileSync(path.join(__dirname, "..", "pref.html"), "utf8");
  const dom = fakeDom(page);
  const store = { engineId: "mlx-whisper", language: "zh" };
  const preferences = {
    get(name, callback) {
      callback(store[name]);
    },
    set(name, value) {
      store[name] = value;
    },
  };

  const { preferences: unused, ...rest } = { preferences: preferences };
  const document = dom;
  const getElementsByName = dom.getElementsByName.bind(dom);
  const querySelectorAll = dom.querySelectorAll.bind(dom);

  // The script of the player, as it is in SettingsPagePlugin.swift.
  const inputs = querySelectorAll("input[data-pref-key]");
  const radioNames = new Set();
  inputs.forEach((input) => {
    const key = input.dataset.prefKey;
    const type = input.type;
    if (type === "radio") {
      radioNames.add(input.name);
    } else {
      preferences.get(key, (value) => {
        if (type === "number") {
          input.value = parseFloat(value);
        } else if (type === "checkbox") {
          input.checked = value;
        } else {
          input.value = value;
        }
      });
      input.addEventListener("change", () => {
        let value = input.value;
        switch (input.dataset.type) {
          case "int":
            value = parseInt(value);
            break;
          case "float":
            value = parseFloat(value);
            break;
        }
        preferences.set(
          key,
          input.type === "checkbox" ? !!input.checked : value
        );
      });
    }
  });
  radioNames.forEach((name) => {
    const group = getElementsByName(name);
    preferences.get(name, (value) => {
      group.forEach((input) => {
        if (input.value === value) input.checked = true;
        input.addEventListener("change", () => {
          if (input.checked) preferences.set(name, input.value);
        });
      });
    });
  });

  // The setting that is stored is the one that is marked.
  const engines = getElementsByName("engineId");
  const marked = engines.filter((input) => input.checked);
  assert.strictEqual(marked.length, 1, "exactly one engine is marked");
  assert.strictEqual(marked[0].value, "mlx-whisper", "the stored engine is marked");

  // And a change is written back.
  const custom = engines.find((input) => input.value === "custom");
  custom.checked = true;
  custom.fire("change");
  assert.strictEqual(store.engineId, "custom", "the new engine is stored");
});

test("no model of the machine of the author is the default", () => {
  const info = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "Info.json"), "utf8")
  );
  assert.strictEqual(info.preferenceDefaults.modelPath, "");
  assert.strictEqual(
    String(info.preferenceDefaults.whisperPath).indexOf("/Users/"),
    -1,
    "the default must not point at the machine of the author"
  );
});

test("the decoder in the plugin and the one in the repository are the same", () => {
  // The plugin carries its own copy of the helper, so that it stays a plain
  // set of scripts. The two have to be the same, or the user would run
  // another program than the one in the repository.
  const real = require("../decoder.js");
  const source = fs.readFileSync(path.join(__dirname, "..", "tools", "vina.swift"), "utf8");
  assert.strictEqual(real.SWIFT_SOURCE, source);
});


console.log("\nplugin structure");

test("every module is loaded at the top level only", () => {
  // The player resolves a module path relative to the script that is being
  // evaluated at that moment. Outside of an evaluation there is no such
  // script, and asking for a module then ends the player. So a module may
  // only be loaded while the file that asks for it is being read.
  const files = ["main.js", "srt.js", "worker.js", "engines.js", "models.js", "decoder.js"];
  for (const name of files) {
    const source = fs.readFileSync(path.join(__dirname, "..", name), "utf8");
    const lines = source.split("\n");
    let inTopLevel = true;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*require\s*\(/.test(line)) {
        assert.ok(
          !/^\s/.test(line),
          name + ":" + (i + 1) + " loads a module from inside a function"
        );
      }
    }
  }
});

console.log("\nmain.js");

// The tests must not depend on anything that is installed on the machine of
// the person who runs them, so a file that every system has is used as a
// stand in for the engine and for the model.
const EXISTING_TOOL = "/bin/sh";

function basePreferences(extra) {
  return Object.assign(
    {
      engineId: "whisper-cpp",
      enginePath: "",
      whisperPath: EXISTING_TOOL,
      modelPath: EXISTING_TOOL,
      language: "zh",
      subtitleScript: "simplified",
      chunkSeconds: "30",
      // The fingerprint covers the length of the first chunk as well. The
      // settings are read through config.js, which caps the first chunk at
      // thirty seconds, so the preference object used here has to carry the
      // same value or the test computes a different fingerprint than the
      // plugin does.
      firstChunkSeconds: 30,
      tailSeconds: "2",
      autoLoad: true,
      autoTranscribe: false,
    },
    extra || {}
  );
}

/**
 * A worker that reports a duration and produces one cue per chunk.
 *
 * It keeps the context of every call, so a test can look at what the plugin
 * handed over to the engine.
 */
function stubWorker(cues, options) {
  const real = require("../worker.js");
  const opts = options || {};
  const contexts = [];
  return {
    contexts,
    planChunks: real.planChunks,
    // The run cuts the chunk that holds the playhead at every turn, so the
    // stand in has to offer that too. It is the real one: where the cuts
    // land is not what these tests are about.
    splitChunkAtPlayhead: real.splitChunkAtPlayhead,
    chunkDirectory: () => "/tmp/iina-sub-test/chunks",
    clearChunkDirectory: async () => {},
    probeDuration: async () => 60000,
    durationOf: async (mediaPath, knownMs) => (knownMs && knownMs > 0 ? knownMs : 60000),
    async transcribeChunk(context, engine, chunk, onProgress) {
      contexts.push(context);
      if (onProgress) onProgress(50);
      if (opts.failOn && opts.failOn.indexOf(chunk.index) !== -1) {
        throw new Error("this chunk does not work");
      }
      if (opts.onChunk) await opts.onChunk(chunk, contexts.length);
      return cues || [{ start: 0, end: 2000, text: "测试字幕" }];
    },
  };
}

function stubDecoder() {
  const real = require("../decoder.js");
  return {
    // The fingerprint of a transcript covers the decoder, so the stand in
    // has to carry the same source as the real one.
    SWIFT_SOURCE: real.SWIFT_SOURCE,
    ensureDecoder: async () => ({ command: "/data/bin/vina", args: [], compiled: true }),
    writeWav: async (outputPath) => ({ path: outputPath, silent: false, message: "" }),
    durationOf: async () => 0,
    prepareDecoder: async () => null,
  };
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * The mark that the plugin writes when a transcript is complete.
 *
 * The test asks the plugin's own code for it, so that a change in the way
 * the mark is built does not turn into a test that fails for the wrong
 * reason.
 */
async function cacheStamp(media, preferences, trackIndex) {
  const srtMod = require("../srt.js");
  const realDecoder = require("../decoder.js");
  return srtMod.transcriptFingerprint(
    media,
    preferences,
    srtMod.sha256(realDecoder.SWIFT_SOURCE || "").slice(0, 32),
    trackIndex === undefined ? 0 : trackIndex
  );
}

asyncTest("a transcript that was stopped half way is not a valid cache", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  let mock = null;
  const worker = stubWorker(null, {
    onChunk: async (chunk, done) => {
      // The user stops the run after the second chunk, so that the first
      // one is already on the disk.
      if (done < 2) return;
      const cancel = mock.menu.items.find(
        (i) => i.title === "Cancel Transcription (stop the current run)"
      );
      cancel.action();
    },
  });
  mock = loadPlugin(
    {
      path: media,
      duration: 120,
      preferences: basePreferences({ autoTranscribe: true }),
    },
    { "worker.js": worker, "decoder.js": stubDecoder() }
  );

  mock.event.emit("iina.file-loaded");
  await wait(200);

  // The transcript is there, but it is not marked as complete.
  const srtMod = require("../srt.js");
  const subtitle = srtMod.internalSubtitlePathFor(media);
  const stamp = srtMod.stampPathFor(media);
  assert.ok(fs.existsSync(subtitle), "the part that was transcribed is kept");
  assert.ok(!fs.existsSync(stamp), "a half written transcript is not marked as complete");

  // A new run does not take it for a finished one.
  const second = stubWorker();
  const mock2 = loadPlugin(
    {
      path: media,
      duration: 120,
      preferences: basePreferences({ autoTranscribe: true }),
    },
    { "worker.js": second, "decoder.js": stubDecoder() }
  );
  mock2.event.emit("iina.file-loaded");
  await wait(200);
  assert.ok(second.contexts.length > 0, "the file is transcribed again");

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("a chunk that fails does not stop the whole run", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const worker = stubWorker(null, { failOn: [1] });
  const mock = loadPlugin(
    {
      path: media,
      duration: 120,
      preferences: basePreferences({ autoTranscribe: true }),
    },
    { "worker.js": worker, "decoder.js": stubDecoder() }
  );

  mock.event.emit("iina.file-loaded");
  await wait(250);

  // The chunks after the failed one are still transcribed.
  assert.ok(worker.contexts.length > 2, "the run went on after the failed chunk");

  // A transcript with a hole in it is not a valid cache.
  const srtMod = require("../srt.js");
  const stamp = srtMod.stampPathFor(media);
  assert.ok(!fs.existsSync(stamp), "a transcript with a hole is not marked as complete");

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("the subtitles of another file are not put on the screen", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const first = path.join(tmp, "one.mp4");
  const second = path.join(tmp, "two.mp4");
  fs.writeFileSync(first, "x");
  fs.writeFileSync(second, "x");

  let mock = null;
  const worker = stubWorker(null, {
    onChunk: async () => {
      // The viewer opens another file while the first one is transcribed.
      mock.__setPath(second);
      mock.event.emit("iina.file-loaded");
    },
  });
  mock = loadPlugin(
    {
      path: first,
      duration: 120,
      preferences: basePreferences({ autoTranscribe: true }),
    },
    { "worker.js": worker, "decoder.js": stubDecoder() }
  );

  mock.event.emit("iina.file-loaded");
  await wait(250);

  const added = mock.calls.commands.filter((c) => c.name === "sub-add");
  const srtMod = require("../srt.js");
  const firstKey = srtMod.sha256(first).slice(0, 32);
  for (const command of added) {
    assert.ok(
      command.args[0].indexOf(firstKey) === -1,
      "the subtitles of the first file were put on the screen of the second one"
    );
  }

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("registers its menu items", () => {
  const mock = loadPlugin({});
  const titles = mock.menu.items.map((i) => i.title);
  assert.ok(titles.includes("Generate Subtitles Now"));
  assert.ok(titles.includes("Regenerate Subtitles (discard the cache)"));
  assert.ok(titles.includes("Cancel Transcription (stop the current run)"));
  assert.ok(titles.includes("Transcribe All Videos in This Folder"));
  assert.ok(titles.includes("Export Subtitles Next to the Video"));
});

test("the menu holds no more than five entries", () => {
  // The player only shows the first five entries of a plugin menu and puts
  // the rest behind a "More…" item.
  const mock = loadPlugin({});
  const items = mock.menu.items.filter((i) => !i.separator);
  assert.ok(items.length <= 5, "the menu holds " + items.length + " entries");
});

test("the sidebar can ask the plugin to fetch a model", () => {
  const mock = loadPlugin({});
  assert.strictEqual(typeof mock.sidebar.onMessage, "function");
});

test("the export command has a shortcut and the cancel command another", () => {
  const mock = loadPlugin({});
  const exportItem = mock.menu.items.find(
    (i) => i.title === "Export Subtitles Next to the Video"
  );
  const cancelItem = mock.menu.items.find(
    (i) => i.title === "Cancel Transcription (stop the current run)"
  );
  assert.ok(exportItem.options.keyBinding, "the export command needs a shortcut");
  assert.ok(cancelItem.options.keyBinding, "the cancel command needs a shortcut");
});

test("nothing is written next to the video before the export is asked for", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const mock = loadPlugin({
    path: media,
    duration: 60,
    preferences: basePreferences(),
  });

  const siblings = fs.readdirSync(tmp);
  assert.deepStrictEqual(siblings, ["lesson.mp4"]);
  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("the export command writes the transcript next to the video", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const mock = loadPlugin({
    path: media,
    duration: 60,
    preferences: basePreferences(),
  });

  // Put a transcript into the plugin folder, the way a finished run would.
  const internal = mock.utils.resolvePath(
    require("../srt.js").internalSubtitlePathFor(media)
  );
  fs.mkdirSync(path.dirname(internal), { recursive: true });
  fs.writeFileSync(internal, "1\n00:00:01,000 --> 00:00:03,000\n导出的字幕\n");

  const item = mock.menu.items.find(
    (i) => i.title === "Export Subtitles Next to the Video"
  );
  await item.action();

  const target = path.join(tmp, "lesson.srt");
  assert.ok(fs.existsSync(target), "the subtitle should sit next to the video");
  assert.ok(fs.readFileSync(target, "utf8").includes("导出的字幕"));

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("the export leaves nothing else behind", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const mock = loadPlugin({
    path: media,
    duration: 60,
    preferences: basePreferences(),
  });

  const internal = mock.utils.resolvePath(
    require("../srt.js").internalSubtitlePathFor(media)
  );
  fs.mkdirSync(path.dirname(internal), { recursive: true });
  fs.writeFileSync(internal, "1\n00:00:01,000 --> 00:00:03,000\n转写稿\n");

  const item = mock.menu.items.find(
    (i) => i.title === "Export Subtitles Next to the Video"
  );
  await item.action();

  // The folder of the video holds the video and the subtitle, and nothing
  // else. No temporary file, no file with a strange name.
  assert.deepStrictEqual(fs.readdirSync(tmp).sort(), ["lesson.mp4", "lesson.srt"]);

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("the export overwrites a subtitle file that is already there", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");
  // A subtitle file from an earlier run is still next to the video.
  fs.writeFileSync(path.join(tmp, "lesson.srt"), "1\n00:00:00,000 --> 00:00:01,000\n旧的\n");

  const mock = loadPlugin({
    path: media,
    duration: 60,
    preferences: basePreferences(),
  });

  const internal = mock.utils.resolvePath(
    require("../srt.js").internalSubtitlePathFor(media)
  );
  fs.mkdirSync(path.dirname(internal), { recursive: true });
  fs.writeFileSync(internal, "1\n00:00:01,000 --> 00:00:03,000\n新的\n");

  const item = mock.menu.items.find(
    (i) => i.title === "Export Subtitles Next to the Video"
  );
  await item.action();

  const written = fs.readFileSync(path.join(tmp, "lesson.srt"), "utf8");
  assert.ok(written.includes("新的"), "the new transcript should have replaced the old one");
  assert.ok(!written.includes("旧的"));

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("the export asks before it writes a transcript that is not complete", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const mock = loadPlugin({
    path: media,
    duration: 60,
    preferences: basePreferences(),
    confirm: false,
  });

  const internal = mock.utils.resolvePath(
    require("../srt.js").internalSubtitlePathFor(media)
  );
  fs.mkdirSync(path.dirname(internal), { recursive: true });
  fs.writeFileSync(internal, "1\n00:00:01,000 --> 00:00:03,000\n不完整的\n");

  const item = mock.menu.items.find(
    (i) => i.title === "Export Subtitles Next to the Video"
  );
  await item.action();

  // The user said no, so nothing was written next to the video.
  assert.ok(!fs.existsSync(path.join(tmp, "lesson.srt")));

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("the exported subtitle has the permissions of the video", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");
  fs.chmodSync(media, 0o600);

  const mock = loadPlugin({
    path: media,
    duration: 60,
    preferences: basePreferences(),
  });

  const internal = mock.utils.resolvePath(
    require("../srt.js").internalSubtitlePathFor(media)
  );
  fs.mkdirSync(path.dirname(internal), { recursive: true });
  fs.writeFileSync(internal, "1\n00:00:01,000 --> 00:00:03,000\n私密的\n");

  const item = mock.menu.items.find(
    (i) => i.title === "Export Subtitles Next to the Video"
  );
  await item.action();

  const target = path.join(tmp, "lesson.srt");
  assert.ok(fs.existsSync(target), "the subtitle should sit next to the video");
  const bits = fs.statSync(target).mode & 0o777;
  assert.strictEqual(bits.toString(8), "600");

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("the saved transcripts can be removed", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const mock = loadPlugin({
    path: media,
    duration: 60,
    preferences: basePreferences(),
  });

  const srtMod = require("../srt.js");
  const subtitle = srtMod.internalSubtitlePathFor(media);
  const stamp = srtMod.stampPathFor(media);
  fs.mkdirSync(path.dirname(subtitle), { recursive: true });
  fs.mkdirSync(path.dirname(stamp), { recursive: true });
  fs.writeFileSync(subtitle, "1\n00:00:01,000 --> 00:00:03,000\n转写稿\n");
  fs.writeFileSync(stamp, "abc");

  mock.event.emit("iina.window-loaded");
  await wait(50);

  const clear = mock.sidebar.listeners["clearTranscripts"];
  assert.ok(clear, "the sidebar should be able to ask for the transcripts to be removed");
  await clear();

  assert.ok(!fs.existsSync(subtitle), "the transcript should be gone");
  assert.ok(!fs.existsSync(stamp), "the mark of the transcript should be gone");
  assert.ok(fs.existsSync(media), "the video itself is not touched");

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("the first run without the program offers to fetch it", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const mock = loadPlugin(
    {
      path: media,
      duration: 60,
      // The path of the program points at nothing, and it is not the one of
      // the bundle either.
      preferences: basePreferences({
        whisperPath: "/nope/whisper-cli",
        modelPath: EXISTING_TOOL,
        autoTranscribe: true,
      }),
    },
    { "worker.js": stubWorker(), "decoder.js": stubDecoder() }
  );

  const asks = [];
  mock.utils.ask = (message) => {
    asks.push(String(message));
    return false;
  };

  mock.event.emit("iina.file-loaded");
  await wait(200);

  assert.ok(asks.length >= 1, "the user is asked");
  assert.ok(asks[0].toLowerCase().indexOf("speech recognition") !== -1, asks[0]);
  assert.ok(asks[0].indexOf("brew install whisper.cpp") !== -1, "the way of Homebrew is named");

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("a fetched program is used without being fetched again", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const mock = loadPlugin(
    {
      path: media,
      duration: 60,
      preferences: basePreferences({
        whisperPath: "/nope/whisper-cli",
        modelPath: EXISTING_TOOL,
        autoTranscribe: true,
      }),
    },
    { "worker.js": stubWorker(), "decoder.js": stubDecoder() }
  );

  // A bundle is already unpacked and marked as the right one.
  const engines = require("../engines.js");
  const binary = engines.bundledBinaryPath();
  const library = require("path").join(
    require("path").dirname(binary),
    "whisper.framework",
    "whisper"
  );
  fs.mkdirSync(require("path").dirname(library), { recursive: true });
  fs.writeFileSync(binary, "#!/bin/sh\nexit 0\n");
  fs.chmodSync(binary, 0o755);
  fs.writeFileSync(library, "library");
  fs.writeFileSync(
    require("path").join(require("path").dirname(binary), ".stamp"),
    engines.WHISPER_BUNDLE_SHA256 + "\n"
  );

  let asked = false;
  mock.utils.ask = () => {
    asked = true;
    return true;
  };

  mock.event.emit("iina.file-loaded");
  await wait(200);

  assert.ok(!asked, "a program that is already there is used without a question");
  assert.strictEqual(mock.preferences.get("whisperPath"), binary);

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("a fetched program does not silence the question about the model", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  // The engine says the program is not there, and that the bundled copy is
  // ready as soon as it is asked for.
  const engineStub = {
    getEngine() {
      return {
        id: "whisper-cpp",
        label: "whisper.cpp",
        requiresModel: true,
        available: () => false,
        run: async () => [],
      };
    },
    list: () => [],
    bundledBinaryPath: () => "/data/whisper/whisper-cli",
    bundledIsValid: async () => true,
    ensureBundledWhisper: async () => "/data/whisper/whisper-cli",
  };

  const mock = loadPlugin(
    {
      path: media,
      duration: 60,
      preferences: basePreferences({ whisperPath: "", modelPath: "", autoTranscribe: true }),
    },
    { "engines.js": engineStub, "worker.js": stubWorker(), "decoder.js": stubDecoder() }
  );

  const asks = [];
  mock.utils.ask = (message) => {
    asks.push(String(message));
    return false;
  };

  mock.event.emit("iina.file-loaded");
  await wait(300);

  // The program was found in its own copy, so nothing was asked about it.
  // The model is still missing, and that has to be asked about.
  assert.ok(
    asks.some((m) => m.indexOf("speech model") !== -1),
    "the question about the model was swallowed: " + asks.join(" | ")
  );

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("the first run without a model offers to fetch one", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const mock = loadPlugin(
    {
      path: media,
      duration: 60,
      preferences: basePreferences({ modelPath: "", autoTranscribe: true }),
    },
    { "worker.js": stubWorker(), "decoder.js": stubDecoder() }
  );

  const asks = [];
  mock.utils.ask = (message) => {
    asks.push(String(message));
    return false;
  };

  mock.event.emit("iina.file-loaded");
  await wait(200);

  // The offer is made once, and it names what is fetched and how big it is.
  assert.strictEqual(asks.length, 1, asks.join("|"));
  assert.ok(asks[0].indexOf("speech model") !== -1, asks[0]);
  assert.ok(asks[0].indexOf("MB") !== -1, "the size of the model is named");
  assert.ok(
    !mock.calls.commands.some((c) => c.name === "sub-add"),
    "nothing is loaded when there is no model"
  );

  // A user who said no is not asked again in this launch.
  mock.event.emit("iina.file-loaded");
  await wait(100);
  assert.strictEqual(asks.length, 1, "the offer is made once per launch");

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("answering yes to the offer fetches the model and transcribes", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const mock = loadPlugin(
    {
      path: media,
      duration: 60,
      preferences: basePreferences({ modelPath: "", autoTranscribe: true }),
    },
    { "worker.js": stubWorker(), "decoder.js": stubDecoder() }
  );

  // The download cannot run in a test, so a file stands for the model that
  // was fetched, and the questions about its size and its sum are answered
  // the way the upstream repository would answer them.
  const catalog = require("../models.js").MODELS;
  const wanted = catalog.find((m) => m.name === "ggml-large-v3-turbo-q5_0.bin");
  mock.utils.ask = () => true;
  const originalExec = mock.utils.exec;
  mock.utils.exec = async (command, args) => {
    const target = args[args.length - 1];
    if (command === "/usr/bin/curl") {
      const partial = args[args.length - 2];
      fs.mkdirSync(path.dirname(partial), { recursive: true });
      fs.writeFileSync(partial, "model");
      return { status: 0, stdout: "", stderr: "" };
    }
    if (command === "/usr/bin/stat" && String(args[1]).indexOf("%z") !== -1) {
      if (String(target).indexOf("/models/") !== -1) {
        return { status: 0, stdout: wanted.bytes + "|1600000000|999", stderr: "" };
      }
    }
    if (command === "/usr/bin/shasum") {
      return { status: 0, stdout: wanted.sha256 + "  " + target + "\n", stderr: "" };
    }
    return originalExec(command, args);
  };

  mock.event.emit("iina.file-loaded");
  await wait(300);

  const stored = String(mock.preferences.get("modelPath") || "");
  assert.ok(stored.endsWith("ggml-large-v3-turbo-q5_0.bin"), stored);
  assert.ok(fs.existsSync(stored), "the model is on the disk");
  assert.ok(
    mock.calls.commands.some((c) => c.name === "sub-add"),
    "the video that was open is transcribed after the fetch"
  );

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("the sidebar can name the model to fetch", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const mock = loadPlugin(
    {
      path: media,
      duration: 60,
      preferences: basePreferences(),
    },
    { "worker.js": stubWorker(), "decoder.js": stubDecoder() }
  );

  mock.event.emit("iina.window-loaded");
  await wait(50);

  // The catalogue was sent to the sidebar.
  const modelsMessage = mock.sidebar.messages.find((m) => m.name === "models");
  assert.ok(modelsMessage, "the catalogue is sent to the sidebar");
  assert.ok(modelsMessage.data.models.length >= 5, "the catalogue holds the models");

  // The handler of the sidebar takes the name and fetches without asking
  // anything. The download is answered the way the upstream repository
  // would answer it.
  const catalog = require("../models.js").MODELS;
  const wanted = catalog.find((m) => m.name === "ggml-base.bin");
  const originalExec = mock.utils.exec;
  mock.utils.exec = async (command, args) => {
    const target = args[args.length - 1];
    if (command === "/usr/bin/curl") {
      const partial = args[args.length - 2];
      fs.mkdirSync(path.dirname(partial), { recursive: true });
      fs.writeFileSync(partial, "model");
      return { status: 0, stdout: "", stderr: "" };
    }
    if (command === "/usr/bin/stat" && String(args[1]).indexOf("%z") !== -1) {
      if (String(target).indexOf("/models/") !== -1) {
        return { status: 0, stdout: wanted.bytes + "|1600000000|999", stderr: "" };
      }
    }
    if (command === "/usr/bin/shasum") {
      return { status: 0, stdout: wanted.sha256 + "  " + target + "\n", stderr: "" };
    }
    return originalExec(command, args);
  };

  let prompted = false;
  mock.utils.prompt = () => {
    prompted = true;
    return null;
  };
  const handler = mock.sidebar.listeners["downloadModel"];
  assert.ok(handler, "the sidebar can ask for a model to be fetched");
  await handler({ name: "ggml-base.bin" });

  const stored = String(mock.preferences.get("modelPath") || "");
  assert.ok(stored.endsWith("ggml-base.bin"), stored);
  assert.ok(!prompted, "nothing had to be typed");

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("the plugin never renames a file, which the player cannot do", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const worker = stubWorker();
  const mock = loadPlugin(
    {
      path: media,
      duration: 60,
      preferences: basePreferences({ autoTranscribe: true }),
    },
    { "worker.js": worker, "decoder.js": stubDecoder() }
  );

  // The file API of the player has no rename function, so a plugin that
  // uses one breaks as soon as it is called.
  let used = 0;
  mock.file.move = function () {
    used++;
  };

  mock.event.emit("iina.file-loaded");
  await wait(300);

  assert.strictEqual(used, 0, "the plugin must not use file.move");
  assert.ok(worker.contexts.length > 0, "the file should have been transcribed");

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("a valid cache is loaded as a subtitle track", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const preferences = basePreferences();
  const mock = loadPlugin({
    path: media,
    duration: 60,
    preferences,
  });

  // Build the cache the way the plugin itself would.
  const srtMod = require("../srt.js");
  const stamp = await cacheStamp(media, preferences);

  const subtitle = srtMod.internalSubtitlePathFor(media);
  const stampFile = srtMod.stampPathFor(media);
  fs.mkdirSync(path.dirname(subtitle), { recursive: true });
  fs.mkdirSync(path.dirname(stampFile), { recursive: true });
  fs.writeFileSync(subtitle, "1\n00:00:01,000 --> 00:00:03,000\n缓存\n");
  fs.writeFileSync(stampFile, stamp);

  mock.event.emit("iina.file-loaded");
  await wait(120);

  const add = mock.calls.commands.find((c) => c.name === "sub-add");
  assert.ok(add, "the cached transcript should be loaded");
  assert.strictEqual(add.args[0], subtitle);

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("a subtitle that the player already has is not added a second time", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");
  // The transcript was exported, so the player picks the file up on its own.
  fs.writeFileSync(path.join(tmp, "lesson.srt"), "1\n00:00:01,000 --> 00:00:03,000\n好的\n");

  const preferences = basePreferences();
  const mock = loadPlugin({
    path: media,
    duration: 60,
    preferences,
    tracks: [
      { type: "video", selected: true },
      { type: "sub", selected: true, "external-filename": path.join(tmp, "lesson.srt") },
    ],
  });

  const srtMod = require("../srt.js");
  const stamp = await cacheStamp(media, preferences);
  const subtitle = srtMod.internalSubtitlePathFor(media);
  const stampFile = srtMod.stampPathFor(media);
  fs.mkdirSync(path.dirname(subtitle), { recursive: true });
  fs.mkdirSync(path.dirname(stampFile), { recursive: true });
  fs.writeFileSync(subtitle, "1\n00:00:01,000 --> 00:00:03,000\n缓存\n");
  fs.writeFileSync(stampFile, stamp);

  mock.event.emit("iina.file-loaded");
  await wait(120);

  const add = mock.calls.commands.find((c) => c.name === "sub-add");
  assert.ok(!add, "the track the player already has must not be added again");

  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("a stale cache is not loaded", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const mock = loadPlugin({
    path: media,
    duration: 60,
    preferences: basePreferences(),
  });

  const srtMod = require("../srt.js");
  const subtitle = srtMod.internalSubtitlePathFor(media);
  const stampFile = srtMod.stampPathFor(media);
  fs.mkdirSync(path.dirname(subtitle), { recursive: true });
  fs.mkdirSync(path.dirname(stampFile), { recursive: true });
  fs.writeFileSync(subtitle, "1\n00:00:01,000 --> 00:00:03,000\n旧的\n");
  fs.writeFileSync(stampFile, "deadbeef");

  mock.event.emit("iina.file-loaded");
  await wait(120);

  const add = mock.calls.commands.find((c) => c.name === "sub-add");
  assert.ok(!add, "a stale cache must not be loaded");
  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("a video without a cache is transcribed on its own", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const mock = loadPlugin(
    {
      path: media,
      duration: 60,
      preferences: basePreferences({ autoTranscribe: true }),
    },
    { "worker.js": stubWorker(), "decoder.js": stubDecoder() }
  );

  mock.event.emit("iina.file-loaded");
  await wait(300);

  const add = mock.calls.commands.find((c) => c.name === "sub-add");
  assert.ok(add, "the transcript should be loaded as a subtitle track");
  assert.ok(mock.calls.osd.some((m) => m.includes("subtitles ready")));
  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("a video with a cache is not transcribed again", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const preferences = basePreferences({ autoTranscribe: true });
  const mock = loadPlugin(
    { path: media, duration: 60, preferences },
    { "worker.js": stubWorker(), "decoder.js": stubDecoder() }
  );

  const srtMod = require("../srt.js");
  const stamp = await cacheStamp(media, preferences);
  const subtitle = srtMod.internalSubtitlePathFor(media);
  const stampFile = srtMod.stampPathFor(media);
  fs.mkdirSync(path.dirname(subtitle), { recursive: true });
  fs.mkdirSync(path.dirname(stampFile), { recursive: true });
  fs.writeFileSync(subtitle, "1\n00:00:01,000 --> 00:00:03,000\n缓存\n");
  fs.writeFileSync(stampFile, stamp);

  mock.event.emit("iina.file-loaded");
  await wait(300);

  assert.ok(
    !mock.calls.osd.some((m) => m.includes("starting transcription")),
    "a file that already has a transcript must not be transcribed again"
  );
  fs.rmSync(tmp, { recursive: true, force: true });
});

asyncTest("the audio track is counted among the audio tracks only", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iina-sub-test-"));
  const media = path.join(tmp, "lesson.mp4");
  fs.writeFileSync(media, "x");

  const worker = stubWorker();
  const mock = loadPlugin(
    {
      path: media,
      duration: 60,
      preferences: basePreferences({ autoTranscribe: true }),
      // The second of the two audio tracks is the one being played. The
      // player numbers it 2, because it counts the video track as well.
      tracks: [
        { type: "video", selected: true, "ff-index": 0 },
        { type: "audio", selected: false, "ff-index": 1 },
        { type: "audio", selected: true, "ff-index": 2 },
      ],
    },
    { "worker.js": worker, "decoder.js": stubDecoder() }
  );

  mock.event.emit("iina.file-loaded");
  await wait(300);

  assert.ok(worker.contexts.length > 0, "the file should have been transcribed");
  // The decoder counts its tracks among the audio tracks only, so the number
  // has to be one and not two.
  for (const context of worker.contexts) {
    assert.strictEqual(context.audioTrackIndex, 1);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------

runAll().then(() => {
  console.log("\n" + passed + " passed, " + failed + " failed");
  if (failed > 0) {
    console.log("\nFailures:");
    for (const f of failures) {
      console.log("  " + f.name);
      console.log(
        "    " +
          (f.error && f.error.stack
            ? f.error.stack.split("\n").slice(0, 3).join("\n    ")
            : f.error)
      );
    }
    process.exit(1);
  }
});
