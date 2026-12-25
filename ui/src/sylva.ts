import { els } from "./state";
import type { SylvaMood, SylvaSceneController } from "./sylva-scene";

let controller: SylvaSceneController | null = null;
let currentSylvaMood: SylvaMood | null = null;
let loading = false;
let mountGeneration = 0;
let lastButterflyCue = 0;
let lastPulseCue = 0;

function destroyScene(host: HTMLElement | null): void {
  mountGeneration += 1;
  loading = false;
  currentSylvaMood = null;
  if (controller) {
    controller.destroy();
    controller = null;
  }
  if (host) {
    host.classList.add("hidden");
    host.classList.remove("is-ready");
    host.dataset.state = "idle";
    host.innerHTML = "";
  }
}

export function syncSylvaBackdrop(): void {
  const host = els.sylvaBackdrop;
  if (!host) return;
  const welcomeOpen = !els.welcomeOverlay.classList.contains("hidden");
  const authOpen = !els.authOverlay.classList.contains("hidden");
  if ((!welcomeOpen && !authOpen) || document.hidden) {
    destroyScene(host);
    return;
  }

  const desiredMood: SylvaMood = authOpen ? "auth" : "welcome";
  host.classList.remove("hidden");

  if (controller) {
    if (desiredMood !== currentSylvaMood) {
      currentSylvaMood = desiredMood;
      controller.setMood(desiredMood);
      if (desiredMood === "auth") controller.triggerPulse();
    }
    return;
  }

  if (loading) {
    currentSylvaMood = desiredMood;
    return;
  }

  host.dataset.state = "loading";
  loading = true;
  currentSylvaMood = desiredMood;
  const gen = ++mountGeneration;

  import("./sylva-scene")
    .then(({ mountSylvaScene }) => {
      if (gen !== mountGeneration || document.hidden) {
        return;
      }
      controller = mountSylvaScene(host, currentSylvaMood ?? desiredMood);
      loading = false;
    })
    .catch((err) => {
      if (gen === mountGeneration) {
        loading = false;
        host.dataset.state = "idle";
      }
      console.error("Failed to load Sylva backdrop:", err);
    });
}

export function cueWelcomeButterfly(): void {
  const now = performance.now();
  if (now - lastButterflyCue < 2500) return;
  lastButterflyCue = now;
  controller?.triggerButterfly();
}

export function cueWelcomePulse(): void {
  const now = performance.now();
  if (now - lastPulseCue < 1800) return;
  lastPulseCue = now;
  controller?.triggerPulse();
}

export function initSylvaListeners(): void {
  document.addEventListener("visibilitychange", syncSylvaBackdrop);
}
