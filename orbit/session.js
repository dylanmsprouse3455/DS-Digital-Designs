    function buildSummary() {
      const durationSeconds = session.totalMs / 1000;
      const voiceSeconds = session.voicedMs / 1000;
      const pitchMedian = median(session.pitches);
      const pitchLow = percentile(session.pitches, .1);
      const pitchHigh = percentile(session.pitches, .9);
      const loudnessMedian = median(session.loudness);
      const cadenceMedian = median(session.cadenceSamples.filter((value) => value > 0));
      const pitchVariation = median(session.variationSamples.filter((value) => value > 0));
      const voiceRatio = session.totalMs > 0 ? session.voicedMs / session.totalMs : 0;
      const usable =
        durationSeconds >= MIN_USABLE_SECONDS &&
        voiceSeconds >= MIN_VOICED_SECONDS &&
        session.pitches.length >= 12 &&
        Number.isFinite(pitchMedian);

      const baselineBefore = createBaseline();

      return {
        id: (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`),
        createdAt: Date.now(),
        durationSeconds: Number(durationSeconds.toFixed(2)),
        voiceSeconds: Number(voiceSeconds.toFixed(2)),
        voiceRatio: Number(voiceRatio.toFixed(4)),
        pitchMedian: Number.isFinite(pitchMedian) ? Number(pitchMedian.toFixed(2)) : null,
        pitchLow: Number.isFinite(pitchLow) ? Number(pitchLow.toFixed(2)) : null,
        pitchHigh: Number.isFinite(pitchHigh) ? Number(pitchHigh.toFixed(2)) : null,
        pitchVariation: Number.isFinite(pitchVariation) ? Number(pitchVariation.toFixed(2)) : null,
        loudnessMedian: Number.isFinite(loudnessMedian) ? Number(loudnessMedian.toFixed(2)) : null,
        cadenceMedian: Number.isFinite(cadenceMedian) ? Number(cadenceMedian.toFixed(2)) : null,
        pulseCount: session.pulses.length,
        usable,
        includedInBaseline: usable && settings.useForBaseline,
        baselineAtAnalysis: baselineBefore.ready ? baselineBefore : null,
        comparison: baselineBefore.ready ? {
          pitchPercent: percentDifference(pitchMedian, baselineBefore.pitch),
          loudnessPercent: percentDifference(loudnessMedian, baselineBefore.loudness),
          cadencePercent: percentDifference(cadenceMedian, baselineBefore.cadence),
          variationPercent: percentDifference(pitchVariation, baselineBefore.variation),
          voiceRatioPercent: percentDifference(voiceRatio, baselineBefore.voiceRatio)
        } : null,
        timeline: session.timeline
      };
    }

    function buildPlainLanguage(summary) {
      if (!summary.usable) {
        return `This session was saved, but it was too short or did not contain enough clear voiced audio to update the baseline. Try speaking naturally for at least ${MIN_USABLE_SECONDS} seconds.`;
      }

      if (!summary.comparison) {
        const count = createBaseline().count;
        return `Usable baseline session ${Math.min(3, count)} of 3. Orbit is learning your usual pitch, loudness, cadence, and variation.`;
      }

      const c = summary.comparison;
      const pieces = [
        `Pitch was ${relativeLabel(c.pitchPercent, "higher", "lower")} (${signedPercent(c.pitchPercent)}).`,
        `Cadence was ${relativeLabel(c.cadencePercent, "faster", "slower")} (${signedPercent(c.cadencePercent)}).`,
        `Loudness was ${relativeLabel(c.loudnessPercent, "stronger", "quieter")} (${signedPercent(c.loudnessPercent)}).`,
        `Pitch movement was ${relativeLabel(c.variationPercent, "more varied", "steadier")} (${signedPercent(c.variationPercent)}).`
      ];
      return pieces.join(" ");
    }

    function signedPercent(value) {
      if (!Number.isFinite(value)) return "not available";
      return `${value > 0 ? "+" : ""}${Math.round(value)}%`;
    }

    function renderSummary(summary) {
      const blocks = [
        ["Duration", formatTime(summary.durationSeconds)],
        ["Median pitch", Number.isFinite(summary.pitchMedian) ? `${Math.round(summary.pitchMedian)} Hz` : "Not enough data"],
        ["Pitch range", Number.isFinite(summary.pitchLow) && Number.isFinite(summary.pitchHigh) ? `${Math.round(summary.pitchLow)}–${Math.round(summary.pitchHigh)} Hz` : "Not enough data"],
        ["Cadence", Number.isFinite(summary.cadenceMedian) ? `${Math.round(summary.cadenceMedian)} pulses/min` : "Not enough data"],
        ["Loudness", Number.isFinite(summary.loudnessMedian) ? `${Math.round(summary.loudnessMedian)}/100` : "Not enough data"],
        ["Voice time", `${Math.round(summary.voiceRatio * 100)}%`]
      ];

      summaryGrid.innerHTML = blocks.map(([label, value]) => `
        <div class="summary-block"><span>${label}</span><strong>${value}</strong></div>
      `).join("");

      summaryCopy.textContent = buildPlainLanguage(summary);
      summaryCard.classList.add("visible");
    }

    async function stopSession() {
      if (!running) return;
      running = false;

      if (recorder && recorder.state !== "inactive") recorder.stop();
      if (stream) stream.getTracks().forEach((track) => track.stop());
      if (sourceNode) sourceNode.disconnect();
      if (audioContext && audioContext.state !== "closed") await audioContext.close();

      recorder = null;
      stream = null;
      analyser = null;
      sourceNode = null;
      audioContext = null;

      currentSummary = buildSummary();
      sessions.unshift(currentSummary);
      sessions = sessions.slice(0, MAX_HISTORY);
      saveSessions();

      renderSummary(currentSummary);
      renderHistory();
      updateBaselineUi();

      stateLabel.textContent = "Complete";
      mainNumber.textContent = Number.isFinite(currentSummary.pitchMedian)
        ? `${Math.round(currentSummary.pitchMedian)}`
        : "Saved";
      mainUnit.textContent = Number.isFinite(currentSummary.pitchMedian)
        ? "Hz median pitch"
        : "not enough pitch data";
      liveStatus.textContent = "microphone off";
      permissionMessage.textContent = currentSummary.usable
        ? (currentSummary.includedInBaseline ? "Session saved and included in your local baseline." : "Session saved without changing your baseline.")
        : "Session saved, but it was not usable for the baseline.";

      stopBtn.classList.add("hidden");
      startBtn.classList.remove("hidden");
      startBtn.textContent = "Start another session";
      timerEl.textContent = formatTime(currentSummary.durationSeconds);
    }

    function downloadBlob(blob, filename) {
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1200);
    }

    function audioExtension(type) {
      if (type.includes("mp4")) return "m4a";
      if (type.includes("ogg")) return "ogg";
      return "webm";
    }

    function summaryText(summary) {
      return [
        `Orbit voice session — ${new Date(summary.createdAt).toLocaleString()}`,
        `Duration: ${formatTime(summary.durationSeconds)}`,
        `Median pitch: ${Number.isFinite(summary.pitchMedian) ? `${Math.round(summary.pitchMedian)} Hz` : "not available"}`,
        `Pitch range: ${Number.isFinite(summary.pitchLow) && Number.isFinite(summary.pitchHigh) ? `${Math.round(summary.pitchLow)}–${Math.round(summary.pitchHigh)} Hz` : "not available"}`,
        `Cadence: ${Number.isFinite(summary.cadenceMedian) ? `${Math.round(summary.cadenceMedian)} pulses/min` : "not available"}`,
        `Loudness: ${Number.isFinite(summary.loudnessMedian) ? `${Math.round(summary.loudnessMedian)}/100` : "not available"}`,
        `Voice time: ${Math.round(summary.voiceRatio * 100)}%`,
        "",
        buildPlainLanguage(summary),
        "",
        "Reminder: these are microphone-based communication measurements, not emotion, truthfulness, or medical conclusions."
      ].join("\n");
    }

    startBtn.addEventListener("click", startSession);
    stopBtn.addEventListener("click", stopSession);

    downloadAudioBtn.addEventListener("click", () => {
      if (!recordedBlob) return;
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      downloadBlob(recordedBlob, `orbit-session-${stamp}.${audioExtension(recordedBlob.type)}`);
    });

    downloadDataBtn.addEventListener("click", () => {
      if (!currentSummary) return;
      const blob = new Blob([JSON.stringify(currentSummary, null, 2)], { type: "application/json" });
      const stamp = new Date(currentSummary.createdAt).toISOString().replace(/[:.]/g, "-");
      downloadBlob(blob, `orbit-session-${stamp}.json`);
    });

    copySummaryBtn.addEventListener("click", async () => {
      if (!currentSummary) return;
      const text = summaryText(currentSummary);
      try {
        await navigator.clipboard.writeText(text);
        const original = copySummaryBtn.textContent;
        copySummaryBtn.textContent = "Copied";
        setTimeout(() => copySummaryBtn.textContent = original, 1300);
      } catch {
        window.prompt("Copy your Orbit summary:", text);
      }
    });

    baselineToggle.addEventListener("click", () => {
      settings.useForBaseline = !settings.useForBaseline;
      setSwitch(baselineToggle, settings.useForBaseline);
      saveSettings();
    });

    motionToggle.addEventListener("click", () => {
      settings.reducedMotion = !settings.reducedMotion;
      setSwitch(motionToggle, settings.reducedMotion);
      saveSettings();
    });

    resetBtn.addEventListener("click", () => {
      const confirmed = window.confirm("Delete all saved Orbit session summaries and reset the baseline on this device?");
      if (!confirmed) return;
      sessions = [];
      localStorage.removeItem(STORAGE_KEY);
      renderHistory();
      updateBaselineUi();
      summaryCard.classList.remove("visible");
      permissionMessage.textContent = "Local session history and baseline deleted.";
    });

    window.addEventListener("resize", resizeCanvas, { passive: true });
    window.addEventListener("pagehide", () => {
      if (stream) stream.getTracks().forEach((track) => track.stop());
      if (audioContext && audioContext.state !== "closed") audioContext.close();
    });

    resizeCanvas();
    renderHistory();
    updateBaselineUi();
    animationFrame = requestAnimationFrame(drawLiquid);
