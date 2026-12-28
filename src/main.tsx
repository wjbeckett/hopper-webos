// First, so the stand-ins for webOS 5 exist before any other module runs (#710).
import "./platform/legacyPolyfills";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { AppNoticeHost } from "./components/AppNotice";
import { RemoteStatusHost } from "./components/RemoteStatus";
import { RemotePickerHost } from "./components/RemotePicker";
import { HouseholdPinHost } from "./components/HouseholdPin";
import { loadHouseholdPin } from "./core/childLock";
import "./styles.css";
import { afterBootSplashStarts, releaseBootSplashWhenDone } from "./core/bootSplash";
import { applyReduceMotion } from "./core/reduceMotion";
import { migrateSignIns, serverRegistry } from "./core/serverRegistry";
import { startLaunchHome } from "./core/launchHome";
import { requiresSelectionAtLaunch } from "./core/profileLaunch";
import { loadSecrets } from "./core/secureStore";
import { watchAudioGuidance } from "./platform/audioGuidance";
import { probeDisplayHdr } from "./platform/displayHdr";
import { probeDtsAudio } from "./platform/dtsAudio";
import { loadFlexGapFallback } from "./platform/flexGap";
import { refreshSoundOutput } from "./platform/soundOutput";

// webOS TVs run an old Chromium (87 on webOS 22) on a weak GPU. This class
// switches on the lighter paint rules in styles.css.
if (/Web0S|webOS/i.test(navigator.userAgent)) document.documentElement.classList.add("webos");
// The build, for scripts/speed-budget.mjs to stamp its results with.
(window as Window & { __hopperBuild?: { version: string; commit: string } }).__hopperBuild = { version: __APP_VERSION__, commit: __APP_COMMIT__ };
// This TV's Reduce Motion choice, on the page before the app is drawn.
applyReduceMotion();
// webOS 5 and 6 (Chrome 68 and 79) have no flex gap; it gets a stand-in stylesheet (platform/flexGap).
loadFlexGapFallback();
// Asked now so the answer is in before the first playback request (platform/displayHdr).
void probeDisplayHdr();
void probeDtsAudio();
void refreshSoundOutput();
// Whether the screen reader is on, for the player's timers and the screensaver (#459).
watchAudioGuidance();

// Sign-in tokens are encrypted at rest (core/secureStore). Decrypt them before anything reads
// a session; the static splash in index.html is already on screen meanwhile.
const secretsStartedAt = performance.now();
void loadSecrets()
  .then(loadHouseholdPin)
  .then(migrateSignIns)
  .catch(error => console.warn("[Hopper] secure storage", error))
  .finally(() => {
    console.info(`[Hopper] sign-in storage ready in ${Math.round(performance.now() - secretsStartedAt)} ms`);
    const session = serverRegistry.active()?.session;
    releaseBootSplashWhenDone(Boolean(session));
    // Home's rows, asked for before the app renders (#424). Not when a profile is chosen first, nor
    // on the dev server, whose requests go through its proxy.
    if (session && !import.meta.env.DEV && !requiresSelectionAtLaunch()) startLaunchHome(session);
    afterBootSplashStarts(() => {
      ReactDOM.createRoot(document.getElementById("root")!).render(
        <React.StrictMode>
          <App />
          <AppNoticeHost />
          <RemotePickerHost />
          <RemoteStatusHost />
          <HouseholdPinHost />
        </React.StrictMode>
      );
    });
  });
