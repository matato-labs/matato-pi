export const help = `Usage: pi-bot <command>

  backend     Run the backend in this terminal, without Electron
  install     Enable and start the Linux backend at boot for your user
  status      Show backend service status and configuration path
  restart     Restart the backend (interrupts active work)
  uninstall   Stop the backend and remove boot startup; keep all data

Service commands require Linux with systemd. Use a private HTTPS proxy to
connect the desktop app to the backend. Never publish the backend unauthenticated.
`;

export type Command = 'backend' | 'install' | 'status' | 'restart' | 'uninstall' | 'help';

export function parseCommand(args: Array<string>): Command {
  if (args.length === 0 || (args.length === 1 && ['--help', '-h', 'help'].includes(args[0])))
    return 'help';
  if (
    args.length === 1 &&
    ['backend', 'install', 'status', 'restart', 'uninstall'].includes(args[0])
  )
    return args[0] as Command;

  throw new Error('Invalid command. Run pi-bot --help.');
}
