import { dialog, type BrowserWindow } from 'electron';

function originOf(url: string): string | undefined {
  return URL.canParse(url) ? new URL(url).origin : undefined;
}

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
    originOf(url) === targetOrigin() &&
    originOf(contents.getURL()) === targetOrigin();

  contents.session.setPermissionCheckHandler((sender, permission, origin, details) =>
    Boolean(
      approvedOrigin === targetOrigin() &&
      permission === 'media' &&
      details.mediaType === 'audio' &&
      details.isMainFrame &&
      trusted(sender, origin),
    ),
  );

  contents.session.setPermissionRequestHandler((sender, permission, respond, details) => {
    if (
      permission !== 'media' ||
      !details.isMainFrame ||
      !('mediaTypes' in details) ||
      details.mediaTypes?.length !== 1 ||
      details.mediaTypes[0] !== 'audio' ||
      !trusted(sender, details.requestingUrl)
    ) {
      respond(false);
      return;
    }

    if (approvedOrigin === targetOrigin()) {
      respond(true);
      return;
    }

    const requestedDocument = generation;
    void dialog
      .showMessageBox(window, {
        type: 'question',
        message: 'Allow microphone access for dictation?',
        detail: `${targetOrigin()} sends your finished recording to the configured transcription provider.`,
        buttons: ['Cancel', 'Allow microphone'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      .then(
        ({ response }) => {
          const allowed =
            response === 1 &&
            requestedDocument === generation &&
            trusted(sender, details.requestingUrl);
          if (allowed) approvedOrigin = targetOrigin();
          respond(allowed);
        },
        () => respond(false),
      );
  });
}
