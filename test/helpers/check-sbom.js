'use strict';
// CI check of the SBOMs one build step wrote. FILES holds the step's artifact-paths output; among
// those, the files of FORMAT (spdx or cyclonedx) must number COUNT, each a document of that format
// made by the pinned Syft that names its project.
//
//   FILES="$paths" node test/helpers/check-sbom.js FORMAT COUNT
const fs = require('fs');
const path = require('path');
const { SYFT_VERSION, FORMATS } = require('../../src/sbom');

function fail(message) {
  console.log(`::error::${message}`);
  process.exit(1);
}

const [format, count] = process.argv.slice(2);
if (!FORMATS[format] || !/^\d+$/.test(count || '')) fail('usage: FILES=... node test/helpers/check-sbom.js spdx|cyclonedx COUNT');
const ext = `.${FORMATS[format].ext}`;
const files = (process.env.FILES || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l.endsWith(ext));
if (files.length !== Number(count)) fail(`expected ${count} ${ext} file(s) among the artifacts, got ${files.length}`);

for (const file of files) {
  const name = path.basename(file);
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    fail(`${name}: ${e.message}`);
  }
  const expect = (ok, why) => ok || fail(`${name} ${why}`);
  if (format === 'spdx') {
    const tool = `Tool: syft-${SYFT_VERSION}`;
    expect(doc.spdxVersion === 'SPDX-2.3' && doc.SPDXID === 'SPDXRef-DOCUMENT', 'is not an SPDX 2.3 document');
    expect(((doc.creationInfo || {}).creators || []).includes(tool), `was not made by ${tool}`);
    expect(doc.name && Array.isArray(doc.packages) && doc.packages.length, 'names no project or lists no packages');
    console.log(`${name}: SPDX 2.3 for ${doc.name}, ${doc.packages.length} package(s)`);
  } else {
    const meta = doc.metadata || {};
    expect(doc.bomFormat === 'CycloneDX' && /^1\.\d+$/.test(doc.specVersion || ''), 'is not a CycloneDX document');
    expect(((meta.tools || {}).components || []).some((t) => t.name === 'syft' && t.version === SYFT_VERSION), `was not made by syft ${SYFT_VERSION}`);
    expect(meta.component && meta.component.name, 'names no project');
    console.log(`${name}: CycloneDX ${doc.specVersion} for ${meta.component.name}, ${(doc.components || []).length} component(s)`);
  }
}
