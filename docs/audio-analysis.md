# Live input analysis

Which numbers of the live input you can turn. Setup is in the README's
[Live input](../README.md#live-input); how to run the service by hand and its
`ready`, `state`, `event`, `error`, `end` and `bands` lines are spelled out at the
top of `src/analysis/live.py`.

## Tuning

`RealtimeConfig` and `RhythmConfig` are in `src/analysis/config.py`.
The live service builds its `RealtimeConfig` in `live.live_config()` (22.05 kHz,
a 256-sample hop, a 1024-point FFT). The fields most worth reaching for:

| Parameter | Default | Turn it when |
|---|---|---|
| `RealtimeConfig.onset_k` | 1.6 | onsets are missed (lower) or hats and noise count as onsets (raise) |
| `RealtimeConfig.history_sec` | 10.0 | the thresholds and the tempo window should remember more or less |
| `RealtimeConfig.phase_window_sec` | 4.0 | the grid should outvote longer syncopation (raise) or follow a drifting tempo faster (lower) |
| `RealtimeConfig.phase_lock_strength` | 0.5 | the grid jitters (lower) or lags a phase change (raise) |
| `RealtimeConfig.frequency_lock_strength` | 0.012 | a syncopated passage drags the tempo (lower) |
| `RealtimeConfig.section_step` | 0.55 | section changes and drops are missed (lower) or invented (raise) |
| `RealtimeConfig.quiet_rms` / `quiet_after_sec` | 1e-4 / 3.0 | an idle source is not recognised as silent |
| `RealtimeConfig.silence_share` / `silence_after_sec` | 0.05 / 0.4 | a pause is not called a silence (raise the share) or a soft passage is (lower it) |
| `RealtimeConfig.sound_share` | 0.2 | after a hush or a tail the music is back too late (lower) or the hush itself counts as back (raise) |
| `RealtimeConfig.sound_over_pause` | 1.5 | hiss in a pause ends the silence (raise) or soft music over hiss does not (lower) |
| `RhythmConfig.tempo_prior_bpm` | 120.0 | a genre with a consistently different tactus (drum & bass, dub) |

The streaming analyser asks the tempo estimate for 60–190 BPM instead of
`RhythmConfig`'s 55–200 defaults.

Show-side pacing is in `src/show/live-director.ts`: `ROTATE_BARS` (a new look
after sixteen bars), `HAND_HOLD_MS` (how long a look picked by hand holds),
`ACCENT_COOLDOWN_MS`, `PEAK_DECAY_PER_SEC` and `CHARACTER_SMOOTHING`. Which look
it picks and which burst a drop gets is `pickPattern` and `dropBurst` in
`src/show/look.ts`. The show is dark from the analyser's `SILENCE` to its `SOUND`.
