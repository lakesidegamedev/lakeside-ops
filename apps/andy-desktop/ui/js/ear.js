// Runs beside the sound card and hands over what the microphone hears.
class Ear extends AudioWorkletProcessor {
  constructor() { super(); this.held = new Float32Array(1024); this.at = 0; }
  process([input]) {
    const sound = input?.[0];
    if (!sound) return true;
    for (const x of sound) {
      this.held[this.at++] = x;
      if (this.at === this.held.length) { this.port.postMessage(this.held.slice()); this.at = 0; }
    }
    return true;
  }
}
registerProcessor("ear", Ear);
