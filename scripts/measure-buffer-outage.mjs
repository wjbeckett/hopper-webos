import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { observeOutage } from "./tvbench/buffer-outage.mjs";

const seconds = Number(process.argv[2] ?? 60);
if (!Number.isFinite(seconds) || seconds < 2 || seconds > 300) {
  console.error("Usage: TV_HOST=<TV address> node scripts/measure-buffer-outage.mjs [seconds, 2–300]");
  process.exit(1);
}

const { attach, sleep } = await import("./tvbench/tv.mjs");
const probe = "window.__hopperBufferOutageBench";
const owner = JSON.stringify(randomUUID());
const ownsProbe = `${probe} && ${probe}.owner === ${owner}`;
let tv;
let input;
let armAttempted = false;
let canceled = false;

function cancel() {
  canceled = true;
  input?.close();
}

process.on("SIGINT", cancel);
try {
  tv = await attach({ remoteKeys: false });
  // The timeout also lets us exit if the inspector disconnects during a request.
  const evaluate = expression => {
    let timeout;
    const deadline = new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error("Inspector timeout")), 5000);
    });
    return Promise.race([tv.evaluate(expression), deadline]).finally(() => clearTimeout(timeout));
  };

  armAttempted = true;
  const armed = await evaluate(`(function () {
    if (${probe} && !${probe}.read()) return false;
    var video = document.querySelector("video.player");
    if (!video || video.paused || video.ended || video.seeking || video.error || video.readyState < 3) return false;
    ${probe} = (${observeOutage.toString()})(video, ${seconds});
    ${probe}.owner = ${owner};
    return true;
  })()`);
  if (canceled) {
    console.error("Observation canceled.");
  } else if (!armed) {
    console.error("Start steady playback and ensure no other observer is attached.");
    process.exitCode = 1;
  } else {
    input = createInterface({ input: process.stdin });
    input.on("SIGINT", cancel);
    input.on("close", () => { canceled = true; });
    input.on("line", line => {
      const method = { down: "markOutage", restore: "markRecovery" }[line.trim()];
      if (method !== "markOutage" && method !== "markRecovery") return;
      void evaluate(`${ownsProbe} && ${probe}.${method}()`).then(accepted => {
        if (accepted) console.error(method === "markOutage" ? "Outage marked. Stop the server now." : "Recovery window marked. Start the server now.");
      }).catch(cancel);
    });

    console.error("Type down just before stopping the server. For a restart run, type restore just before starting it.");
    const deadline = Date.now() + (seconds + 65) * 1000;
    while (!canceled && Date.now() < deadline) {
      const result = await evaluate(`${ownsProbe} ? ${probe}.read()
        : { outcome: ${probe} ? "observer-replaced" : "page-reloaded" }`);
      if (canceled) break;
      if (result) {
        console.log(JSON.stringify(result, null, 2));
        break;
      }
      await sleep(250);
    }
    if (canceled) console.error("Observation canceled.");
  }
} catch {
  console.error("Could not complete the observation. Check the TV inspector connection and playback.");
  process.exitCode = 1;
} finally {
  input?.close();
  if (armAttempted) {
    let cleanupTimeout;
    await Promise.race([
      tv.evaluate(`if (${ownsProbe}) { ${probe}.stop(); delete ${probe}; }`).catch(() => {}),
      new Promise(resolve => { cleanupTimeout = setTimeout(resolve, 1000); }),
    ]);
    clearTimeout(cleanupTimeout);
  }
  tv?.close();
  process.off("SIGINT", cancel);
}
