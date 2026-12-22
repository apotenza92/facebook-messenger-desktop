import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import {
  getContentViewBounds,
  observeContentViewBounds,
  reconcileContentViewBounds,
  type ContentViewBounds,
} from "../src/main/content-view-layout";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${message}\nexpected: ${JSON.stringify(expected)}\nactual:   ${JSON.stringify(actual)}`,
    );
  }
}

function run(): void {
  const mainSource = readFileSync("src/main/main.ts", "utf8");

  if (
    mainSource.includes("contentViewBoundsMonitorInterval") ||
    !/observeContentViewBounds\(\s*mainWindow\.contentView,\s*applyContentViewBounds/.test(
      mainSource,
    )
  ) {
    throw new Error(
      "The content-view monitor must not poll while idle or keep Electron alive during an updater restart",
    );
  }
  if (
    !/app\.on\("before-quit",[\s\S]*?stopContentViewBoundsMonitoring\(\);/.test(
      mainSource,
    )
  ) {
    throw new Error(
      "The content-view monitor must be stopped before Electron quits",
    );
  }

  assertEqual(
    getContentViewBounds({ width: 900, height: 600 }, 56),
    { x: 0, y: -56, width: 900, height: 656 },
    "Messenger header cropping should extend the view without shortening its visible content",
  );

  let viewBounds: ContentViewBounds = {
    x: 0,
    y: -56,
    width: 900,
    height: 656,
  };
  let setBoundsCalls = 0;
  const target = {
    getBounds: () => viewBounds,
    setBounds: (bounds: ContentViewBounds) => {
      setBoundsCalls += 1;
      viewBounds = bounds;
    },
  };

  const root = new EventEmitter();
  let checks = 0;
  const detach = observeContentViewBounds(root, () => {
    checks++;
    assertEqual(
      reconcileContentViewBounds(target, { width: 900, height: 625 }, 56),
      true,
      "A menu hide that grows the client area without a window resize event should reconcile the view",
    );
  });
  assertEqual(checks, 0, "An idle window should not schedule layout checks");
  root.emit("bounds-changed");
  assertEqual(
    checks,
    1,
    "A native menu transition should trigger one layout check",
  );
  detach();
  root.emit("bounds-changed");
  assertEqual(checks, 1, "Detaching should stop layout checks on shutdown");
  assertEqual(
    viewBounds,
    { x: 0, y: -56, width: 900, height: 681 },
    "The Messenger view should fill the client area after the menu bar is hidden",
  );
  assertEqual(
    reconcileContentViewBounds(target, { width: 900, height: 625 }, 56),
    false,
    "An already-correct view should not be resized again",
  );
  assertEqual(
    setBoundsCalls,
    1,
    "Layout monitoring should remain idempotent while the client area is unchanged",
  );

  console.log("PASS content view layout tests");
}

run();
