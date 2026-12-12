/**
 * Loads the plugin with a mocked `iina` global.
 *
 * The modules capture the global when they are read, so a test that swaps
 * the global has to load the plugin again. The stubs replace whole modules,
 * which is how the background work is kept out of the way of the tests that
 * are about the behaviour around it.
 */
const fs = require("fs");
const path = require("path");
const { makeMock } = require("./mock-iina.js");

const ROOT = path.join(__dirname, "..");

// Every module of the plugin holds the `iina` global of the load it was
// built in. A test that swaps the global therefore has to build all of them
// again, not only the ones it names. Purging the whole folder keeps a module
// that was added later from silently surviving with an old mock.
const MODULES = fs
  .readdirSync(ROOT)
  .filter((name) => name.endsWith(".js"))
  .concat(["worker.js", "decoder.js"]);

function loadPlugin(mockOptions, stubs) {
  const mock = makeMock(mockOptions);
  global.iina = mock;

  // The state of the plugin is kept on the global object of the player, so
  // that it survives the player building a module twice. Purging the module
  // cache is therefore not enough: a test that loads the plugin is a new
  // launch of the player and starts from a clean state.
  delete globalThis.__iinaSubState;

  for (const name of MODULES) {
    const resolved = require.resolve(path.join(ROOT, name));
    delete require.cache[resolved];
  }

  if (stubs) {
    for (const name of Object.keys(stubs)) {
      const resolved = require.resolve("../" + name);
      require.cache[resolved] = {
        id: resolved,
        filename: resolved,
        loaded: true,
        exports: stubs[name],
      };
    }
  }

  require("../main.js");
  return mock;
}

/**
 * Loads one module of the plugin again, so that it takes the current
 * `iina` global into account.
 */
function reloadModule(name) {
  delete require.cache[require.resolve("../" + name)];
  return require("../" + name);
}

module.exports = { loadPlugin, reloadModule, MODULES };
