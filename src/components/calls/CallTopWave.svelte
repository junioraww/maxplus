<script>
  import { onMount } from 'svelte';

  export let maskUrl = '';

  onMount(() => {
    if (typeof document === 'undefined') return;
    const w = 360;
    const h = 88;
    const waveH = 16;
    const baseY = h - 6;
    const amp = 10;
    const third = w / 3;

    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(w, 0);
    ctx.lineTo(w, baseY);
    ctx.bezierCurveTo(third * 2, baseY + amp, third, baseY - amp, 0, baseY);
    ctx.closePath();
    ctx.fill();

    maskUrl = c.toDataURL('image/png');
  });
</script>
