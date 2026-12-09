import { dialog, type BrowserWindow } from 'electron';

/** Grant only microphone access, with consent scoped to the current workspace document. */
export function registerWorkspaceMicrophone(window: BrowserWindow, targetOrigin: () => string) {
  const contents = window.webContents;
  let generation = 0;
  let approvedOrigin: string | undefined;

  contents.on('did-start-navigation', (event) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    generation++;
    approvedOrigin = undefined;
  });

  const trusted = (sender: Electron.WebContents | null, url: string) =>
    sender === contents &&
    !window.isDestroyed() &&
    URL.parse(url)?.origin === targetOrigin() &&
    URL.parse(contents.getURL())?.origin === targetOrigin();

  contents.session.setPermissionCheckHandler((sender, permission, origin, details) =>
    Boolean(
      approvedOrigin === targetOrigin() &&
      permission === 'media' &&
      details.mediaType === 'audio' &&
      details.isMainFrame &&
      trusted(sender, origin),
    ),
  );

  contents.session.setPermissionRequestHandler(async (sender, permission, respond, details) => {
    const canRecord = () =>
      permission === 'media' &&
      details.isMainFrame &&
      'mediaTypes' in details &&
      details.mediaTypes?.length === 1 &&
      details.mediaTypes[0] === 'audio' &&
      trusted(sender, details.requestingUrl);

    if (!canRecord()) return respond(false);
    if (approvedOrigin === targetOrigin()) return respond(true);

    const requestedDocument = generation;
    try {
      const { response } = await dialog.showMessageBox(window, {
        type: 'question',
        message: 'Allow microphone access for dictation?',
        detail: `${targetOrigin()} sends your finished recording to OpenAI.`,
        buttons: ['Cancel', 'Allow microphone'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (response !== 1 || requestedDocument !== generation || !canRecord()) return respond(false);
      approvedOrigin = targetOrigin();
    } catch {
      return respond(false);
    }
    respond(true);
  });
}
