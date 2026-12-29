/* global AudioWorkletProcessor, registerProcessor */
// The microphone in parts of 100 ms, as i16. It stays a file of its own (`inlineLimit` in vite.bridge.ts): the policies of our
// pages refuse a worklet out of a string.
const PART = 1600;

class Microphone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.start();
    // What was said until now, though the part is not full.
    this.port.onmessage = () => {
      this.tell();
      this.port.postMessage(null);
    };
  }

  start() {
    this.part = new Int16Array(PART);
    this.length = 0;
    this.power = 0;
  }

  tell() {
    if (this.length === 0) return;
    const pcm = this.part.slice(0, this.length);
    this.port.postMessage({ pcm, rms: Math.sqrt(this.power / this.length) }, [pcm.buffer]);
    this.start();
  }

  process([[sound]]) {
    for (const value of sound ?? []) {
      const sample = Math.max(-1, Math.min(1, value));
      this.part[this.length++] = Math.round(sample * 32767);
      this.power += sample * sample;
      if (this.length === PART) this.tell();
    }
    return true;
  }
}

registerProcessor('microphone', Microphone);
