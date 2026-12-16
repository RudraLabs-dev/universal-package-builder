'use strict';
// Ecosystem registry. Order matters:
//  1. language ecosystems,
//  2. `make` (fallback: only when no language ecosystem owns the directory),
//  3. "passive" packaging formats that live next to a language project.
//
// Adding an ecosystem = one object with { id, label, os, match, detect, requires, plan }.
// `stampsVersion: true` says that its plan puts the `version` input into the package.
// See CONTRIBUTING section in README.md.
const ECOSYSTEMS = [
  require('./node'),
  require('./python'),
  ...require('./jvm'), // maven, gradle, sbt
  require('./go'),
  require('./rust'),
  require('./dotnet'),
  ...require('./scripting'), // ruby, php, dart/flutter, elixir, swift
  ...require('./native'), // cmake, autotools, make (fallback)
  ...require('./packaging'), // docker, helm, debian, rpm, nfpm
];

const BY_ID = Object.fromEntries(ECOSYSTEMS.map((e) => [e.id, e]));

module.exports = { ECOSYSTEMS, BY_ID };
