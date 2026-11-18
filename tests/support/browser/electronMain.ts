import './preload.ts';

// Bundle this test entry separately. The actual desktop owner and security settings stay unchanged.
await import('../../../src/desktop/main.ts');
