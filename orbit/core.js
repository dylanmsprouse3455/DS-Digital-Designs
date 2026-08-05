"use strict";

    const $ = (id) => document.getElementById(id);

    const canvas = $("orbitCanvas");
    const ctx = canvas.getContext("2d");
    const canvasWrap = $("canvasWrap");

    const startBtn = $("startBtn");
    const stopBtn = $("stopBtn");
    const downloadAudioBtn = $("downloadAudioBtn");
    const downloadDataBtn = $("downloadDataBtn");
    const copySummaryBtn = $("copySummaryBtn");
    const timerEl = $("timer");
    const permissionMessage = $("permissionMessage");
    const stateLabel = $("stateLabel");
    const mainNumber = $("mainNumber");
    const mainUnit = $("mainUnit");
    const liveStatus = $("liveStatus");

    const pitchValue = $("pitchValue");
    const loudnessValue = $("loudnessValue");
    const cadenceValue = $("cadenceValue");
    const pauseValue = $("pauseValue");
    const rangeValue = $("rangeValue");
    const voiceTimeValue = $("voiceTimeValue");
    const pitchNote = $("pitchNote");

    const baselineToggle = $("baselineToggle");
    const motionToggle = $("motionToggle");
    const resetBtn = $("resetBtn");

    const comparisonHelp = $("comparisonHelp");
    const baselineBox = $("baselineBox");
    const historyCount = $("historyCount");
    const historyList = $("historyList");

    const summaryCard = $("summaryCard");
    const summaryGrid = $("summaryGrid");
    const summaryCopy = $("summaryCopy");

    const compareEls = {
      pitch: { bar: $("pitchBar"), text: $("pitchCompare") },
      loudness: { bar: $("loudnessBar"), text: $("loudnessCompare") },
      cadence: { bar: $("cadenceBar"), text: $("cadenceCompare") },
      variation: { bar: $("variationBar"), text: $("variationCompare") }
    };

    const STORAGE_KEY = "orbit_voice_sessions_v1";
    const SETTINGS_KEY = "orbit_voice_settings_v1";
    const MAX_HISTORY = 30;
    const BASELINE_WINDOW = 12;
    const MIN_USABLE_SECONDS = 8;
    const MIN_VOICED_SECONDS = 2.5;

    let audioContext = null;
    let analyser = null;
    let sourceNode = null;
    let stream = null;
    let recorder = null;
    let recordedChunks = [];
    let recordedBlob = null;
    let animationFrame = null;
    let pitchFrameCounter = 0;
    let running = false;
    let startTime = 0;
    let lastFrameTime = 0;
    let visualLastTime = 0;
    let lastVoicedAt = 0;
    let lastPulseAt = 0;
    let pulseArmed = true;
    let noiseFloor = 0.008;
    let sessions = loadSessions();
    let settings = loadSettings();
    let currentSummary = null;

    const session = {
      pitches: [],
      loudness: [],
      cadenceSamples: [],
      variationSamples: [],
      voicedMs: 0,
      totalMs: 0,
      pulses: [],
      timeline: []
    };

    const live = {
      rms: 0,
      loudness: 0,
      pitch: null,
      cadence: 0,
      variation: 0,
      voiced: false,
      pause: 0,
      voiceRatio: 0
    };

    const visual = {
      energy: 0,
      pitchLift: 0,
      cadence: 0,
      variation: 0,
      phase: 0,
      idlePhase: 0,
      hue: 252
    };

    const timeData = new Float32Array(2048);
    const recentPitches = [];
    const recentLoudness = [];
    const cadenceWindowMs = 10000;

    function loadSessions() {
      try {
        const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }

    function saveSessions() {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions.slice(0, MAX_HISTORY)));
    }

    function loadSettings() {
      try {
        const parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
        return {
          useForBaseline: parsed.useForBaseline !== false,
          reducedMotion: parsed.reducedMotion === true
        };
      } catch {
        return { useForBaseline: true, reducedMotion: false };
      }
    }

    function saveSettings() {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    }

    function setSwitch(button, on) {
      button.classList.toggle("on", on);
      button.setAttribute("aria-checked", on ? "true" : "false");
    }

    setSwitch(baselineToggle, settings.useForBaseline);
    setSwitch(motionToggle, settings.reducedMotion);

    function resetSessionState() {
      session.pitches = [];
      session.loudness = [];
      session.cadenceSamples = [];
      session.variationSamples = [];
      session.voicedMs = 0;
      session.totalMs = 0;
      session.pulses = [];
      session.timeline = [];
      recentPitches.length = 0;
      recentLoudness.length = 0;
      lastVoicedAt = performance.now();
      lastPulseAt = 0;
      pulseArmed = true;
      noiseFloor = 0.008;
      pitchFrameCounter = 0;
      live.rms = 0;
      live.loudness = 0;
      live.pitch = null;
      live.cadence = 0;
      live.variation = 0;
      live.voiced = false;
      live.pause = 0;
      live.voiceRatio = 0;
      currentSummary = null;
      recordedBlob = null;
      recordedChunks = [];
      downloadAudioBtn.classList.add("hidden");
      summaryCard.classList.remove("visible");
    }

    function median(values) {
      const clean = values.filter(Number.isFinite).sort((a, b) => a - b);
      if (!clean.length) return null;
      const mid = Math.floor(clean.length / 2);
      return clean.length % 2 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
    }

    function mean(values) {
      const clean = values.filter(Number.isFinite);
      return clean.length ? clean.reduce((a, b) => a + b, 0) / clean.length : null;
    }

    function stdDev(values) {
      const avg = mean(values);
      if (!Number.isFinite(avg)) return 0;
      const clean = values.filter(Number.isFinite);
      const variance = clean.reduce((sum, value) => sum + ((value - avg) ** 2), 0) / Math.max(1, clean.length);
      return Math.sqrt(variance);
    }

    function percentile(values, p) {
      const clean = values.filter(Number.isFinite).sort((a,b) => a-b);
      if (!clean.length) return null;
      const index = (clean.length - 1) * p;
      const low = Math.floor(index);
      const high = Math.ceil(index);
      if (low === high) return clean[low];
      return clean[low] + (clean[high] - clean[low]) * (index - low);
    }

    function clamp(value, min, max) {
      return Math.min(max, Math.max(min, value));
    }

    function lerp(a, b, amount) {
      return a + (b - a) * amount;
    }

    function formatTime(seconds) {
      const safe = Math.max(0, Math.floor(seconds));
      return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
    }

    function formatDate(timestamp) {
      return new Date(timestamp).toLocaleString([], {
        month: "short", day: "numeric", hour: "numeric", minute: "2-digit"
      });
    }

    function createBaseline() {
      const usable = sessions
        .filter((item) => item.usable && item.includedInBaseline !== false)
        .slice(0, BASELINE_WINDOW);

      if (usable.length < 3) return { count: usable.length, ready: false };

      return {
        ready: true,
        count: usable.length,
        pitch: median(usable.map((item) => item.pitchMedian)),
        loudness: median(usable.map((item) => item.loudnessMedian)),
        cadence: median(usable.map((item) => item.cadenceMedian)),
        variation: median(usable.map((item) => item.pitchVariation)),
        voiceRatio: median(usable.map((item) => item.voiceRatio))
      };
    }

    function percentDifference(value, baselineValue) {
      if (!Number.isFinite(value) || !Number.isFinite(baselineValue) || baselineValue === 0) return null;
      return ((value - baselineValue) / baselineValue) * 100;
    }

    function relativeLabel(diff, higher, lower, threshold = 5) {
      if (!Number.isFinite(diff)) return "—";
      if (Math.abs(diff) < threshold) return "near baseline";
      return diff > 0 ? higher : lower;
    }

    function setCompareRow(key, diff) {
      const { bar, text } = compareEls[key];
      if (!Number.isFinite(diff)) {
        bar.style.width = "0%";
        bar.style.left = "50%";
        text.textContent = "—";
        return;
      }

      const limited = clamp(diff, -50, 50);
      const width = Math.abs(limited);
      if (limited >= 0) {
        bar.style.left = "50%";
        bar.style.width = `${width}%`;
      } else {
        bar.style.left = `${50 - width}%`;
        bar.style.width = `${width}%`;
      }
      text.textContent = `${diff > 0 ? "+" : ""}${Math.round(diff)}%`;
    }

    function updateBaselineUi() {
      const baseline = createBaseline();
      const needed = Math.max(0, 3 - baseline.count);

      if (!baseline.ready) {
        comparisonHelp.textContent = needed
          ? `Complete ${needed} more usable session${needed === 1 ? "" : "s"} to establish a baseline.`
          : "Baseline is being calculated.";
        baselineBox.innerHTML = `<strong>${baseline.count}/3 baseline sessions.</strong> Speak naturally for at least ${MIN_USABLE_SECONDS} seconds in each session.`;
        Object.keys(compareEls).forEach((key) => setCompareRow(key, null));
      } else {
        comparisonHelp.textContent = `Using the median of ${baseline.count} recent usable sessions.`;
        baselineBox.innerHTML =
          `<strong>Your current baseline:</strong> ${Math.round(baseline.pitch || 0)} Hz pitch, ` +
          `${Math.round(baseline.cadence || 0)} cadence, ${Math.round(baseline.loudness || 0)} loudness level.`;
      }
    }

    function renderHistory() {
      historyCount.textContent = `${sessions.length} saved`;
      if (!sessions.length) {
        historyList.innerHTML = `<div class="history-empty">Your completed sessions will appear here.</div>`;
        return;
      }

      historyList.innerHTML = sessions.slice(0, 12).map((item) => `
        <div class="history-item">
          <div class="history-top">
            <div class="history-date">${formatDate(item.createdAt)}</div>
            <div class="history-duration">${formatTime(item.durationSeconds)}</div>
          </div>
          <div class="history-stats">
            <div class="history-stat"><span>Pitch</span><strong>${Number.isFinite(item.pitchMedian) ? `${Math.round(item.pitchMedian)} Hz` : "—"}</strong></div>
            <div class="history-stat"><span>Cadence</span><strong>${Number.isFinite(item.cadenceMedian) ? Math.round(item.cadenceMedian) : "—"}</strong></div>
            <div class="history-stat"><span>Voice time</span><strong>${Math.round((item.voiceRatio || 0) * 100)}%</strong></div>
          </div>
        </div>
      `).join("");
    }

    function resizeCanvas() {
      const rect = canvasWrap.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(rect.width * ratio));
      canvas.height = Math.max(1, Math.floor(rect.height * ratio));
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    }

    function noise(angle, phase) {
      return (
        Math.sin(angle * 3 + phase * 1.1) * 0.48 +
        Math.sin(angle * 5 - phase * 0.77) * 0.28 +
        Math.sin(angle * 8 + phase * 1.47) * 0.16 +
        Math.sin(angle * 11 - phase * 0.42) * 0.08
      );
    }

