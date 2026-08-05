    function drawLiquid(now) {
      const width = canvasWrap.clientWidth;
      const height = canvasWrap.clientHeight;
      ctx.clearRect(0, 0, width, height);

      const reduce = settings.reducedMotion || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const energyTarget = running ? live.loudness / 100 : 0.06;
      visual.energy = lerp(visual.energy, energyTarget, running ? .12 : .035);

      const baseline = createBaseline();
      const pitchAnchor = baseline.ready ? baseline.pitch : (median(recentPitches) || 180);
      const pitchDiff = live.pitch && pitchAnchor ? clamp((live.pitch - pitchAnchor) / Math.max(80, pitchAnchor), -1, 1) : 0;
      visual.pitchLift = lerp(visual.pitchLift, pitchDiff, .09);
      visual.cadence = lerp(visual.cadence, clamp(live.cadence / 220, 0, 1), .06);
      visual.variation = lerp(visual.variation, clamp(live.variation / 55, 0, 1), .06);

      const dt = Math.min(40, Math.max(8, now - (visualLastTime || now))) / 1000;
      visualLastTime = now;
      visual.phase += dt * (reduce ? .35 : (0.5 + visual.cadence * 2.2));
      visual.idlePhase += dt * .24;
      visual.hue = lerp(visual.hue, 252 - visual.pitchLift * 70, .04);

      const cx = width / 2;
      const cy = height * .49 - visual.pitchLift * Math.min(48, height * .08);
      const baseRadius = Math.min(width, height) * (width < 520 ? .235 : .205);
      const radius = baseRadius * (1 + visual.energy * .33);
      const wobble = reduce ? 2.3 : 6 + visual.energy * 14 + visual.variation * 10;
      const points = width < 480 ? 72 : 96;

      const glow = ctx.createRadialGradient(cx, cy, radius * .1, cx, cy, radius * 1.45);
      glow.addColorStop(0, `hsla(${visual.hue}, 90%, 67%, ${0.23 + visual.energy * .12})`);
      glow.addColorStop(.62, `hsla(${visual.hue + 40}, 78%, 64%, .08)`);
      glow.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.45, 0, Math.PI * 2);
      ctx.fill();

      const gradient = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
      gradient.addColorStop(0, `hsl(${visual.hue}, 88%, 62%)`);
      gradient.addColorStop(.48, `hsl(${visual.hue + 34}, 82%, 59%)`);
      gradient.addColorStop(1, `hsl(${visual.hue + 86}, 80%, 55%)`);

      ctx.beginPath();
      for (let i = 0; i <= points; i++) {
        const angle = (i / points) * Math.PI * 2;
        const pulse = Math.sin(visual.phase * 2.2 + angle * 2) * visual.energy * 4;
        const n = noise(angle, visual.phase) * wobble;
        const idle = Math.sin(angle * 2 + visual.idlePhase) * 2.2;
        const localRadius = radius + n + pulse + idle;
        const x = cx + Math.cos(angle) * localRadius;
        const y = cy + Math.sin(angle) * localRadius * (0.94 + visual.energy * .025);

        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = gradient;
      ctx.shadowColor = `hsla(${visual.hue}, 80%, 45%, .22)`;
      ctx.shadowBlur = 28 + visual.energy * 22;
      ctx.fill();
      ctx.shadowBlur = 0;

      const shine = ctx.createRadialGradient(
        cx - radius * .35, cy - radius * .38, 0,
        cx - radius * .35, cy - radius * .38, radius * .82
      );
      shine.addColorStop(0, "rgba(255,255,255,.46)");
      shine.addColorStop(.28, "rgba(255,255,255,.14)");
      shine.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = shine;
      ctx.beginPath();
      ctx.arc(cx - radius * .19, cy - radius * .20, radius * .77, 0, Math.PI * 2);
      ctx.fill();

      animationFrame = requestAnimationFrame(drawLiquid);
    }

    function rmsFromBuffer(buffer) {
      let sum = 0;
      for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
      return Math.sqrt(sum / buffer.length);
    }

    function estimatePitch(buffer, sampleRate) {
      const size = buffer.length;
      const minHz = 70;
      const maxHz = 500;
      const minLag = Math.floor(sampleRate / maxHz);
      const maxLag = Math.min(Math.floor(sampleRate / minHz), size - 2);

      let rms = 0;
      for (let i = 0; i < size; i++) rms += buffer[i] * buffer[i];
      rms = Math.sqrt(rms / size);
      if (rms < 0.012) return null;

      let bestLag = -1;
      let bestCorrelation = 0;

      for (let lag = minLag; lag <= maxLag; lag++) {
        let correlation = 0;
        let normA = 0;
        let normB = 0;

        for (let i = 0; i < size - lag; i += 2) {
          const a = buffer[i];
          const b = buffer[i + lag];
          correlation += a * b;
          normA += a * a;
          normB += b * b;
        }

        const normalized = correlation / Math.sqrt(Math.max(1e-12, normA * normB));
        if (normalized > bestCorrelation) {
          bestCorrelation = normalized;
          bestLag = lag;
        }
      }

      if (bestLag < 0 || bestCorrelation < 0.72) return null;

      const lag = bestLag;
      const prev = lag > minLag ? autocorrelationAt(buffer, lag - 1) : bestCorrelation;
      const next = lag < maxLag ? autocorrelationAt(buffer, lag + 1) : bestCorrelation;
      const shiftDenominator = 2 * (2 * bestCorrelation - prev - next);
      const shift = Math.abs(shiftDenominator) > 1e-9 ? (next - prev) / shiftDenominator : 0;
      const refinedLag = lag + clamp(shift, -0.5, 0.5);
      const pitch = sampleRate / refinedLag;
      return pitch >= minHz && pitch <= maxHz ? pitch : null;
    }

    function autocorrelationAt(buffer, lag) {
      let correlation = 0;
      let normA = 0;
      let normB = 0;
      for (let i = 0; i < buffer.length - lag; i += 2) {
        const a = buffer[i];
        const b = buffer[i + lag];
        correlation += a * b;
        normA += a * a;
        normB += b * b;
      }
      return correlation / Math.sqrt(Math.max(1e-12, normA * normB));
    }

    function loudnessScore(rms) {
      if (rms <= 0.0001) return 0;
      const db = 20 * Math.log10(rms);
      return clamp(((db + 60) / 48) * 100, 0, 100);
    }

    function updatePulse(now, rms, voiced) {
      const highThreshold = Math.max(noiseFloor * 3.2, 0.025);
      const lowThreshold = highThreshold * 0.68;

      if (!voiced || rms < lowThreshold) pulseArmed = true;

      if (voiced && pulseArmed && rms > highThreshold && now - lastPulseAt > 135) {
        session.pulses.push(now);
        lastPulseAt = now;
        pulseArmed = false;
      }

      const windowStart = now - cadenceWindowMs;
      while (session.pulses.length && session.pulses[0] < windowStart) session.pulses.shift();
      return session.pulses.length * (60000 / cadenceWindowMs);
    }

    function liveBaselineComparisons() {
      const baseline = createBaseline();
      if (!baseline.ready) {
        Object.keys(compareEls).forEach((key) => setCompareRow(key, null));
        return;
      }

      setCompareRow("pitch", percentDifference(live.pitch, baseline.pitch));
      setCompareRow("loudness", percentDifference(live.loudness, baseline.loudness));
      setCompareRow("cadence", percentDifference(live.cadence, baseline.cadence));
      setCompareRow("variation", percentDifference(live.variation, baseline.variation));
    }

    function updateLiveUi() {
      pitchValue.textContent = Number.isFinite(live.pitch) ? `${Math.round(live.pitch)} Hz` : "—";
      loudnessValue.textContent = running ? `${Math.round(live.loudness)}` : "—";
      cadenceValue.textContent = running ? `${Math.round(live.cadence)}` : "—";
      pauseValue.textContent = `${live.pause.toFixed(1)}s`;
      rangeValue.textContent = live.variation > 0 ? `±${Math.round(live.variation)} Hz` : "—";
      voiceTimeValue.textContent = `${Math.round(live.voiceRatio * 100)}%`;

      const baseline = createBaseline();
      if (Number.isFinite(live.pitch) && baseline.ready) {
        const diff = percentDifference(live.pitch, baseline.pitch);
        pitchNote.textContent = relativeLabel(diff, "higher than baseline", "lower than baseline", 4);
      } else {
        pitchNote.textContent = live.voiced ? "current estimate" : "waiting for voice";
      }

      if (running) {
        stateLabel.textContent = live.voiced ? "Listening" : "Pause";
        mainNumber.textContent = Number.isFinite(live.pitch) ? `${Math.round(live.pitch)}` : "···";
        mainUnit.textContent = Number.isFinite(live.pitch) ? "Hz live pitch" : "waiting for a clear voice signal";
        liveStatus.textContent = live.voiced ? "voice detected" : "listening";
      }

      liveBaselineComparisons();
    }

    function collectTimeline(now, elapsed) {
      const last = session.timeline[session.timeline.length - 1];
      if (!last || elapsed - last.t >= 0.2) {
        session.timeline.push({
          t: Number(elapsed.toFixed(2)),
          pitch: Number.isFinite(live.pitch) ? Number(live.pitch.toFixed(1)) : null,
          loudness: Number(live.loudness.toFixed(1)),
          cadence: Number(live.cadence.toFixed(1)),
          pause: Number(live.pause.toFixed(2)),
          voiced: live.voiced
        });
      }
    }

    function analyzeFrame(now) {
      if (!running || !analyser || !audioContext) return;

      analyser.getFloatTimeDomainData(timeData);
      const rms = rmsFromBuffer(timeData);
      live.rms = rms;

      if (rms < Math.max(0.015, noiseFloor * 1.8)) {
        noiseFloor = lerp(noiseFloor, rms, .025);
      }

      const voiceThreshold = Math.max(0.014, noiseFloor * 2.35);
      live.voiced = rms > voiceThreshold;
      live.loudness = lerp(live.loudness, loudnessScore(rms), .18);

      pitchFrameCounter++;
      if (pitchFrameCounter % 4 === 0 && live.voiced) {
        const pitch = estimatePitch(timeData, audioContext.sampleRate);
        if (Number.isFinite(pitch)) {
          const previous = live.pitch;
          live.pitch = Number.isFinite(previous) ? lerp(previous, pitch, .24) : pitch;
          recentPitches.push(live.pitch);
          if (recentPitches.length > 80) recentPitches.shift();
          session.pitches.push(live.pitch);
        }
      }

      if (!live.voiced && performance.now() - lastVoicedAt > 900) live.pitch = null;

      const dt = lastFrameTime ? Math.min(100, now - lastFrameTime) : 16;
      session.totalMs += dt;

      if (live.voiced) {
        session.voicedMs += dt;
        lastVoicedAt = now;
        session.loudness.push(live.loudness);
        recentLoudness.push(live.loudness);
        if (recentLoudness.length > 80) recentLoudness.shift();
      }

      live.pause = Math.max(0, (now - lastVoicedAt) / 1000);
      live.cadence = lerp(live.cadence, updatePulse(now, rms, live.voiced), .14);
      live.variation = recentPitches.length > 5 ? stdDev(recentPitches) : 0;
      live.voiceRatio = session.totalMs > 0 ? session.voicedMs / session.totalMs : 0;

      session.cadenceSamples.push(live.cadence);
      session.variationSamples.push(live.variation);

      const elapsed = (now - startTime) / 1000;
      timerEl.textContent = formatTime(elapsed);
      collectTimeline(now, elapsed);
      updateLiveUi();

      lastFrameTime = now;
      requestAnimationFrame(analyzeFrame);
    }

    function chooseRecorderMimeType() {
      const candidates = [
        "audio/mp4",
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/ogg;codecs=opus"
      ];
      return candidates.find((type) => window.MediaRecorder && MediaRecorder.isTypeSupported(type)) || "";
    }

    async function startSession() {
      if (running) return;

      if (!navigator.mediaDevices?.getUserMedia) {
        permissionMessage.textContent = "This browser does not provide microphone access to this page.";
        return;
      }

      startBtn.disabled = true;
      permissionMessage.textContent = "Requesting microphone permission…";

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: false,
            channelCount: 1
          },
          video: false
        });

        resetSessionState();

        audioContext = new (window.AudioContext || window.webkitAudioContext)();
        await audioContext.resume();
        analyser = audioContext.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0.15;

        sourceNode = audioContext.createMediaStreamSource(stream);
        sourceNode.connect(analyser);

        if (window.MediaRecorder) {
          const mimeType = chooseRecorderMimeType();
          recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
          recordedChunks = [];
          recorder.addEventListener("dataavailable", (event) => {
            if (event.data && event.data.size) recordedChunks.push(event.data);
          });
          recorder.addEventListener("stop", (event) => {
            const type = event.currentTarget?.mimeType || recordedChunks[0]?.type || "audio/webm";
            recordedBlob = new Blob(recordedChunks, { type });
            if (recordedBlob.size) downloadAudioBtn.classList.remove("hidden");
          });
          recorder.start(1000);
        }

        running = true;
        startTime = performance.now();
        lastFrameTime = startTime;
        lastVoicedAt = startTime;
        timerEl.textContent = "00:00";
        stateLabel.textContent = "Listening";
        mainNumber.textContent = "···";
        mainUnit.textContent = "start speaking naturally";
        liveStatus.textContent = "microphone active";
        permissionMessage.textContent = "Microphone active. Speak at a natural distance and volume.";
        startBtn.classList.add("hidden");
        stopBtn.classList.remove("hidden");
        startBtn.disabled = false;
        requestAnimationFrame(analyzeFrame);
      } catch (error) {
        console.error(error);
        if (stream) stream.getTracks().forEach((track) => track.stop());
        if (audioContext && audioContext.state !== "closed") await audioContext.close();
        stream = null;
        audioContext = null;
        analyser = null;
        sourceNode = null;
        recorder = null;
        startBtn.disabled = false;
        permissionMessage.textContent =
          error?.name === "NotAllowedError"
            ? "Microphone permission was denied. Allow microphone access in your browser settings, then try again."
            : `Orbit could not open the microphone: ${error?.message || error}`;
      }
    }

