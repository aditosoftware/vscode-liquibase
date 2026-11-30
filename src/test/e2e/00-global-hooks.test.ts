import assert from "node:assert";
import { LiquibaseGUITestUtils } from "./LiquibaseGUITestUtils";

/**
 * Global cleanup hook for all e2e tests.
 *
 * Open modal dialogs block every click in the VS Code workbench. If a test fails while one is
 * still open - for example the confirmation dialog of the cache removal - all following tests
 * fail with an `ElementClickInterceptedError`. One flaky test would take down the whole suite.
 *
 * Therefore the UI state is cleaned up after every test, also when the test failed.
 *
 * This hook is registered at the root level of this test file, which makes it a global hook for
 * all test files. A `require`/`mochaHooks` entry in `.mocharc.json` does not work here, because
 * extest creates the Mocha instance programmatically and only passes the config options to the
 * Mocha constructor.
 */
teardown(async () => {
  try {
    await LiquibaseGUITestUtils.cleanupUiState();
  } catch (error) {
    // the cleanup must never fail a test - it only tries to keep the tests independent
    console.error("error while cleaning up the UI state after the test", error);
  }
});

/**
 * Tests for the global cleanup behavior.
 */
suite("global hooks", () => {
  /**
   * Verifies that the cleanup used after every test can be executed and leaves no blocking
   * dialog behind. This is the invariant the global teardown above relies on.
   */
  test("should leave no modal dialog open after the cleanup", async () => {
    await LiquibaseGUITestUtils.cleanupUiState();

    assert.strictEqual(await LiquibaseGUITestUtils.isModalDialogOpen(), false);
  });
});
