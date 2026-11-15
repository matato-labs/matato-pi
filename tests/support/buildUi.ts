import { build } from 'vite';

export default async function setup(): Promise<void> {
  await build({ logLevel: 'error' });
}
