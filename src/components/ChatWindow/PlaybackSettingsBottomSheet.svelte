<script>
  import BottomSheet from "$components/main/BottomSheet.svelte";

  export let speed = 1;
  export let rememberSpeed = false;
  export let loop = true;
  export let onSpeedChange = null;
  export let onRememberChange = null;
  export let onLoopChange = null;
  export let close = null;
  export let setBackHandler = null;

  const PRESET_SPEEDS = [0.5, 1.0, 1.25, 1.5, 2.0];

  function formatSpeedBadge(val) {
    return `${Number(val).toFixed(2).replace(".", ",")}×`;
  }

  function formatPresetLabel(val) {
    return String(val).replace(".", ",");
  }

  function handleSliderInput(e) {
    const next = Math.round(parseFloat(e.currentTarget.value) * 20) / 20;
    if (!isNaN(next)) {
      speed = next;
      onSpeedChange?.(speed);
    }
  }

  function selectPreset(preset) {
    speed = preset;
    onSpeedChange?.(preset);
    close?.();
  }

  function handleRememberToggle() {
    rememberSpeed = !rememberSpeed;
    onRememberChange?.(rememberSpeed, speed);
  }

  function handleLoopToggle() {
    loop = !loop;
    onLoopChange?.(loop);
  }

  function handleSheetClose() {
    onRememberChange?.(rememberSpeed, speed);
    close?.();
  }

  $: sliderPercent = Math.max(0, Math.min(100, ((speed - 0.2) / (3.0 - 0.2)) * 100));
</script>

<BottomSheet
  title=""
  showClose={false}
  showHandle={true}
  maxHeight="85vh"
  close={handleSheetClose}
  {setBackHandler}
>
  <div class="playback-sheet-body">
    <div class="speed-header-row">
      <span class="speed-title">Скорость видео</span>
      <span class="speed-value">{formatSpeedBadge(speed)}</span>
    </div>

    <div class="speed-slider-wrap">
      <input
        type="range"
        min="0.2"
        max="3.0"
        step="0.05"
        value={speed}
        on:input={handleSliderInput}
        class="speed-slider"
        style="--speed-progress: {sliderPercent}%;"
        aria-label="Скорость видео"
      />
    </div>

    <div class="speed-presets-row">
      {#each PRESET_SPEEDS as preset}
        <button
          type="button"
          class="speed-preset-btn"
          class:active={Math.abs(speed - preset) < 0.01}
          on:click={() => selectPreset(preset)}
        >
          {formatPresetLabel(preset)}
        </button>
      {/each}
    </div>

    <div class="remember-row">
      <span class="remember-label">Запомнить для других видео</span>
      <button
        type="button"
        role="switch"
        aria-checked={rememberSpeed}
        aria-label="Запомнить для других видео"
        class="remember-switch"
        class:checked={rememberSpeed}
        on:click={handleRememberToggle}
      >
        <span class="remember-switch-thumb"></span>
      </button>
    </div>

    <div class="remember-row">
      <span class="remember-label">Повтор видео</span>
      <button
        type="button"
        role="switch"
        aria-checked={loop}
        aria-label="Повтор видео"
        class="remember-switch"
        class:checked={loop}
        on:click={handleLoopToggle}
      >
        <span class="remember-switch-thumb"></span>
      </button>
    </div>
  </div>
</BottomSheet>

<style>
  .playback-sheet-body {
    display: flex;
    flex-direction: column;
    padding: 8px 16px 12px;
    color: var(--text-primary);
    user-select: none;
  }

  .speed-header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 18px;
  }

  .speed-title {
    font-size: var(--font-size-toolbar, 18px);
    font-weight: 600;
    line-height: 1.3;
    color: var(--text-primary);
  }

  .speed-value {
    font-size: var(--font-size-toolbar, 18px);
    font-weight: 600;
    line-height: 1.3;
    font-variant-numeric: tabular-nums;
    color: var(--text-primary);
  }

  .speed-slider-wrap {
    padding: 6px 0 22px;
    display: flex;
    align-items: center;
  }

  .speed-slider {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 4px;
    border-radius: 2px;
    outline: none;
    cursor: pointer;
    margin: 0;
    background: linear-gradient(
      to right,
      var(--text-primary, #fff) 0%,
      var(--text-primary, #fff) var(--speed-progress, 28.5%),
      rgba(255, 255, 255, 0.22) var(--speed-progress, 28.5%),
      rgba(255, 255, 255, 0.22) 100%
    );
  }

  .speed-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--text-primary, #fff);
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
    cursor: pointer;
  }

  .speed-slider::-moz-range-thumb {
    width: 22px;
    height: 22px;
    border: none;
    border-radius: 50%;
    background: var(--text-primary, #fff);
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
    cursor: pointer;
  }

  .speed-presets-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-bottom: 20px;
  }

  .speed-preset-btn {
    width: 44px;
    height: 44px;
    border-radius: 50%;
    border: none;
    background: rgba(255, 255, 255, 0.1);
    color: var(--text-primary, #fff);
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 0.15s ease, transform 0.1s ease;
    flex-shrink: 0;
  }

  .speed-preset-btn:hover {
    background: rgba(255, 255, 255, 0.18);
  }

  .speed-preset-btn:active {
    transform: scale(0.94);
  }

  .speed-preset-btn.active {
    background: rgba(255, 255, 255, 0.22);
    font-weight: 600;
  }

  .remember-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 4px 0 8px;
  }

  .remember-label {
    font-size: var(--font-size-compact-dynamic, 15px);
    line-height: 1.35;
    color: var(--text-primary);
  }

  .remember-switch {
    position: relative;
    width: 48px;
    height: 28px;
    border-radius: 999px;
    border: 1.5px solid rgba(255, 255, 255, 0.28);
    background: rgba(255, 255, 255, 0.14);
    padding: 0;
    cursor: pointer;
    flex-shrink: 0;
    transition: background-color 0.18s ease, border-color 0.18s ease;
  }

  .remember-switch.checked {
    background: var(--accent-primary, #3b82f6);
    border-color: var(--accent-primary, #3b82f6);
  }

  .remember-switch-thumb {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 19px;
    height: 19px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.72);
    transition: transform 0.18s ease, background-color 0.18s ease;
  }

  .remember-switch.checked .remember-switch-thumb {
    transform: translateX(20px);
    background: #ffffff;
  }
</style>
