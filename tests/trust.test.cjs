const assert = require('node:assert/strict');
const { mkdir, mkdtemp, realpath, rename, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { findTrustedRepository, repositoryIdentity } = require('../dist/trust.cjs');

test('trust covers repositories inside a trusted one', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'warden-trust-')));
  try {
    const parent = join(root, 'atlas'), nested = join(parent, 'trees', 'winter'), sibling = join(root, 'atlas-old');
    for (const path of [parent, sibling]) await mkdir(join(path, '.git'), { recursive: true });
    await mkdir(join(nested, 'src'), { recursive: true });
    await writeFile(join(nested, '.git'), 'gitdir: elsewhere');
    const approved = { [parent]: await repositoryIdentity(parent) };
    const find = async folder => (await findTrustedRepository(approved, folder))?.path;

    assert.equal(await find(parent), parent);
    assert.equal(await find(nested), nested);
    assert.equal(await find(join(nested, 'src')), nested);
    assert.equal(await find(sibling), undefined, 'a shared name prefix is not a parent');
    assert.equal(await find(root), undefined);

    const child = { [nested]: await repositoryIdentity(nested) };
    assert.equal(await findTrustedRepository(child, parent), undefined, 'trust does not extend to the parent');

    // Keep the old marker so its inode cannot be reused.
    await rename(join(parent, '.git'), join(root, 'old'));
    await mkdir(join(parent, '.git'));
    assert.equal(await find(nested), undefined, 'a replaced parent no longer passes on trust');

    approved[parent] = await repositoryIdentity(parent);
    const bare = join(parent, 'bare');
    await mkdir(join(bare, 'objects'), { recursive: true });
    await writeFile(join(bare, 'HEAD'), '');
    assert.equal(await find(bare), undefined, 'a bare repository stored in the project stays untrusted');
  } finally { await rm(root, { recursive: true, force: true }); }
});
