/**
 * What the host told this browser about itself (ServerInfo.client), for menus built outside
 * React. Updated whenever server info is loaded.
 */
let reveal = false;

export function setHostClient(client: { canReveal?: boolean } | undefined) {
  reveal = !!client?.canReveal;
}

/** The host can open its file manager for this browser (it runs on the host, where supported). */
export const canRevealOnHost = () => reveal;
