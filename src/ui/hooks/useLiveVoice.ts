import { useLayoutEffect, useState } from 'react';

import { VoiceConversation, voiceOff, type VoiceView } from './voiceConversation.ts';

/** The enclosing conversation is keyed by session ID. */
export function useLiveVoice(
  id: string,
  view: VoiceView | undefined,
  live: boolean,
  visible: boolean,
) {
  const [state, setState] = useState(voiceOff);
  const [voice] = useState(() => new VoiceConversation(id, setState));

  useLayoutEffect(() => {
    const sync = () => voice.sync(view, live, visible && !document.hidden);
    sync();
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pageshow', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pageshow', sync);
    };
  }, [voice, view, live, visible]);

  useLayoutEffect(() => {
    window.addEventListener('pagehide', voice.end);
    return () => {
      window.removeEventListener('pagehide', voice.end);
      voice.dispose();
    };
  }, [voice]);

  return { state, voice };
}
