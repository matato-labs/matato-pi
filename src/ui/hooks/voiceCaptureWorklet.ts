declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

export type CaptureFrame = { pcm: Int16Array<ArrayBuffer>; level: number };

/** Deliver about 20 ms of audio at a time; the worklet itself outputs silence. */
class VoiceCapture extends AudioWorkletProcessor {
  private pcm = new Int16Array(1024);
  private offset = 0;
  private energy = 0;

  process(inputs: Array<Array<Float32Array>>) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;

    for (const sample of channel) {
      this.energy += sample * sample;
      this.pcm[this.offset++] = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
      if (this.offset === this.pcm.length) this.deliver();
    }
    return true;
  }

  private deliver() {
    const frame: CaptureFrame = { pcm: this.pcm, level: Math.sqrt(this.energy / this.offset) };
    this.port.postMessage(frame, [frame.pcm.buffer]);
    this.pcm = new Int16Array(1024);
    this.offset = 0;
    this.energy = 0;
  }
}

registerProcessor('matato-voice-capture', VoiceCapture);
