declare module 'hoodiecrow-imap' {
  const start: (options: Record<string, unknown>) => {
    server: import('node:net').Server;
    listen(port: number, cb?: () => void): void;
    close(cb?: () => void): void;
    appendMessage(mailbox: string, flags: string[], date: string | false, raw: string): unknown;
  };
  export default start;
}
