// Bitcrusher for the music (music.js), run on the browser's audio thread.
// Makes sound like an old game console's: holds each sample so there are only
// `rate` of them a second, and rounds it to one of the few levels that `bits`
// bits allow. `mix` blends from the untouched sound (0) to the crushed (1).

registerProcessor('crusher', class extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'bits', defaultValue: 4, minValue: 1, maxValue: 16, automationRate: 'k-rate' },
      { name: 'rate', defaultValue: 8000, minValue: 100, maxValue: 96000, automationRate: 'k-rate' },
      { name: 'mix', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.phase = 1;      // reaches 1 when the next sample is due
    this.held = [];      // the sample being held, per channel
    this.started = false;
  }

  process([input], [output], { bits, rate, mix }) {
    // No input: the song hasn't started yet, or is over and so is this.
    if (!input.length) return !this.started;
    this.started = true;
    const levels = 2 ** (bits[0] - 1); // each side of zero
    const step = Math.min(1, rate[0] / sampleRate);
    const wet = mix[0];
    for (let i = 0; i < input[0].length; i++) {
      const due = this.phase >= 1;
      if (due) this.phase -= 1;
      this.phase += step;
      for (let c = 0; c < output.length; c++) {
        const x = (input[c] || input[0])[i];
        if (due) this.held[c] = Math.max(-1, Math.min(1, Math.round(x * levels) / levels));
        output[c][i] = x + ((this.held[c] || 0) - x) * wet;
      }
    }
    return true;
  }
});
