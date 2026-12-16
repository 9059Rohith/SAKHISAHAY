import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import VoiceControls from "./VoiceControls";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("dictates an editable transcript and reads the reply in its own language", () => {
  let recognition;
  class Recognition {
    constructor() {
      recognition = this;
    }
    start() {}
    abort() {}
  }
  vi.stubGlobal("SpeechRecognition", Recognition);
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      constructor(text) {
        this.text = text;
      }
    },
  );
  const speaker = { speak: vi.fn(), cancel: vi.fn() };
  vi.stubGlobal("speechSynthesis", speaker);
  const append = vi.fn();
  render(
    <VoiceControls
      language="en"
      reply={{ language: "kn", text: "sample" }}
      onTranscript={append}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
  expect(recognition.lang).toBe("en-IN");
  recognition.onresult({ results: [[{ transcript: "my test" }]] });
  expect(append).toHaveBeenCalledWith("my test");
  fireEvent.click(screen.getByRole("button", { name: "Read latest reply" }));
  expect(speaker.speak.mock.calls[0][0].lang).toBe("kn-IN");
});
it("routes Kannada dictation through the Android bridge and releases playback", () => {
  const postMessage = vi.fn();
  vi.stubGlobal("SakhiPhone", { postMessage });
  const ua = vi
    .spyOn(navigator, "userAgent", "get")
    .mockReturnValue("SakhiSahayAndroid/1.2.2");
  try {
    const append = vi.fn();
    const view = render(<VoiceControls language="kn" onTranscript={append} />);
    fireEvent.click(screen.getByRole("button"));
    expect(postMessage).toHaveBeenCalledWith("dictate:kn");
    fireEvent(
      window,
      new CustomEvent("sakhiphone", {
        detail: { event: "dictation", value: "test" },
      }),
    );
    expect(append).toHaveBeenCalledWith("test");
    view.unmount();
    expect(postMessage).toHaveBeenCalledWith("stopSpeech");
  } finally {
    ua.mockRestore();
  }
});
