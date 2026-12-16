'use strict';
// JVM: Maven, Gradle (incl. Android & Kotlin) and sbt (Scala).
const path = require('path');
const fsx = require('../util/fsx');
const v = require('../util/versions');
const { wrapper, chmodStep } = require('./_shared');

const DEFAULT_JAVA = '21';
const DISTROS = { tem: 'temurin', temurin: 'temurin', zulu: 'zulu', amzn: 'corretto', corretto: 'corretto', librca: 'liberica', liberica: 'liberica', ms: 'microsoft', microsoft: 'microsoft', sapmchn: 'sapmachine', sapmachine: 'sapmachine', graal: 'graalvm', graalce: 'graalvm', oracle: 'oracle', dragonwell: 'dragonwell' };

/** Explicit Java pin from version files: { version, distribution } or null. */
function javaPin(ctx) {
  const jv = ctx.versionFile(['.java-version']);
  if (jv) return { version: v.javaMajor(jv), distribution: null };
  const sdkman = ctx.findUp(['.sdkmanrc']);
  if (sdkman) {
    const m = (fsx.readText(sdkman) || '').match(/^java=([\d.]+)[^-\s]*(?:-(\w+))?/m);
    if (m) return { version: v.javaMajor(m[1]), distribution: DISTROS[m[2]] || null };
  }
  const tv = ctx.toolVersions().java;
  if (tv) {
    const m = tv.match(/^(?:([a-z]+)\w*-)?(\d[\d.]*)/);
    if (m) return { version: v.javaMajor(m[2]), distribution: DISTROS[m[1]] || null };
  }
  return null;
}

function mavenJava(pom) {
  const prop = (name) => (pom.match(new RegExp(`<${name.replace(/\./g, '\\.')}>\\s*([^<\\s]+)\\s*</`)) || [])[1];
  for (const key of ['maven.compiler.release', 'maven.compiler.target', 'maven.compiler.source', 'java.version', 'jdk.version', 'release']) {
    let val = prop(key);
    if (val && /^\$\{(.+)\}$/.test(val)) val = prop(val.slice(2, -1));
    if (val && /^\d/.test(val)) return v.javaMajor(val);
  }
  return null;
}

function gradleBuildFiles(dir) {
  return fsx
    .walkFiles(dir, { maxDepth: 3, ignoreDir: (n) => n.startsWith('.') || ['build', 'node_modules', 'src'].includes(n) })
    .filter((f) => /(^|\/)(build\.gradle(\.kts)?|[\w.-]+\.gradle\.kts|libs\.versions\.toml)$/.test(f))
    .map((f) => path.join(dir, f));
}

function gradleJava(texts) {
  const found = [];
  const res = [/JavaLanguageVersion\.of\(\s*(\d+)\s*\)/g, /jvmToolchain\(\s*(\d+)\s*\)/g, /JavaVersion\.VERSION_(\d+(?:_\d+)?)/g, /JvmTarget\.JVM_(\d+(?:_\d+)?)/g, /(?:source|target)Compatibility\s*=\s*['"]?(\d+(?:\.\d+)?)/g, /jvmTarget\s*=\s*['"](\d+(?:\.\d+)?)/g];
  for (const t of texts) for (const re of res) for (const m of t.matchAll(re)) found.push(v.javaMajor(m[1].replace('_', '.')));
  return found.length ? v.pickMax(found) : null;
}

/** Highest JDK a Gradle version can run on (https://docs.gradle.org/current/userguide/compatibility.html). */
function gradleMaxJava(gradleVersion) {
  if (!gradleVersion) return null;
  const c = (x) => v.compare(gradleVersion, x) >= 0;
  if (c('9.1')) return '25';
  if (c('8.5')) return '21';
  if (c('7.3')) return '17';
  if (c('7.0')) return '16';
  if (c('6.7')) return '15';
  return '11';
}

const maven = {
  id: 'maven',
  label: 'Maven',
  os: ['linux', 'macos', 'windows'],
  match: (names) => names.has('pom.xml'),
  detect(ctx) {
    const pom = ctx.read('pom.xml') || '';
    const pin = javaPin(ctx);
    const strip = pom.replace(/<parent>[\s\S]*?<\/parent>/, '').replace(/<dependencies>[\s\S]*?<\/dependencies>/g, '').replace(/<build>[\s\S]*?<\/build>/, '');
    return {
      name: (strip.match(/<artifactId>\s*([^<]+?)\s*<\/artifactId>/) || [])[1] || path.basename(ctx.dir),
      version: (strip.match(/<version>\s*([^<$]+?)\s*<\/version>/) || [])[1] || null,
      claims: true,
      toolchain: { java: pin?.version || mavenJava(pom) || DEFAULT_JAVA, 'java-distribution': pin?.distribution || null },
      meta: { wrapper: ctx.has('mvnw'), modules: (pom.match(/<module>/g) || []).length, packaging: (strip.match(/<packaging>\s*(\w+)/) || [])[1] || 'jar' },
    };
  },
  requires: () => [['java'], ['mvn', './mvnw', 'mvnw.cmd']],
  plan(p, b) {
    const mvn = wrapper(b, 'mvnw', 'mvnw.cmd') || 'mvn';
    const goals = b.inputs.runTests ? ['verify'] : ['package', '-DskipTests'];
    return {
      setup: mvn.startsWith('./') ? [chmodStep('mvnw')] : [],
      install: [],
      build: [[mvn, '-B', '-ntp', '-e', ...goals]],
      test: [],
      package: [],
      artifacts: ['**/target/*.{jar,war,ear,zip,tar.gz}', '!**/target/original-*.jar', '!**/target/*-{sources,javadoc,tests}.jar'],
    };
  },
};

const gradle = {
  id: 'gradle',
  label: 'Gradle',
  os: ['linux', 'macos', 'windows'],
  match: (names) => ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'].some((f) => names.has(f)),
  detect(ctx) {
    const files = gradleBuildFiles(ctx.dir);
    const texts = files.map((f) => fsx.readText(f) || '');
    const props = ctx.read('gradle/wrapper/gradle-wrapper.properties') || '';
    const gradleVersion = (props.match(/gradle-(\d+(?:\.\d+)+)(?:-rc-\d+)?-(?:bin|all)\.zip/) || [])[1] || null;
    const pin = javaPin(ctx);
    const wanted = pin?.version || gradleJava(texts);
    const cap = gradleMaxJava(gradleVersion);
    // Default to the newest JDK the wrapper's Gradle can actually run on.
    let java = wanted || (cap && v.compare(cap, DEFAULT_JAVA) < 0 ? cap : DEFAULT_JAVA);
    const android = texts.some((t) => /com\.android\.(application|library)|id\s*\(?\s*["']com\.android/.test(t));
    const settings = ctx.read('settings.gradle.kts') || ctx.read('settings.gradle') || '';
    return {
      name: (settings.match(/rootProject\.name\s*=\s*['"]([^'"]+)/) || [])[1] || path.basename(ctx.dir),
      version: null,
      claims: true,
      toolchain: { java, 'java-distribution': pin?.distribution || null, gradle: ctx.has('gradlew') ? null : 'current' },
      meta: { wrapper: ctx.has('gradlew'), gradleVersion, android },
    };
  },
  requires: () => [['java'], ['gradle', './gradlew', 'gradlew.bat']],
  plan(p, b) {
    const g = wrapper(b, 'gradlew', 'gradlew.bat') || 'gradle';
    return {
      setup: g.startsWith('./') ? [chmodStep('gradlew')] : [],
      install: [],
      build: [[g, '--no-daemon', '--console=plain', b.inputs.runTests ? 'build' : 'assemble']],
      test: [],
      package: [],
      artifacts: [
        '**/build/libs/*.{jar,war,ear}',
        '**/build/distributions/*.{zip,tar,tar.gz,tgz}',
        '**/build/outputs/apk/**/*.apk',
        '**/build/outputs/bundle/**/*.aab',
        '**/build/outputs/aar/*.aar',
        '!**/build/libs/*-plain.jar',
        '!{buildSrc,build-logic}/**',
      ],
    };
  },
};

const sbt = {
  id: 'sbt',
  label: 'sbt (Scala)',
  os: ['linux', 'macos', 'windows'],
  match: (names) => names.has('build.sbt'),
  detect(ctx) {
    const sbtText = ctx.read('build.sbt') || '';
    const pin = javaPin(ctx);
    return {
      name: (sbtText.match(/\bname\s*:=\s*"([^"]+)"/) || [])[1] || path.basename(ctx.dir),
      version: (sbtText.match(/\bversion\s*:=\s*"([^"]+)"/) || [])[1] || null,
      claims: true,
      toolchain: { java: pin?.version || '17', 'java-distribution': pin?.distribution || null, sbt: 'latest' },
      meta: {},
    };
  },
  requires: () => [['java'], ['sbt']],
  plan(p, b) {
    return {
      setup: [],
      install: [],
      build: [['sbt', '-batch', b.inputs.runTests ? 'test' : 'compile', 'package']],
      test: [],
      package: [],
      // sbt 1: target/scala-<v>/*.jar; sbt 2: target/out/jvm/scala-<v>/<module>/*.jar
      artifacts: ['**/target/scala-*/*.jar', '**/target/out/jvm/scala-*/*/*.jar', '!**/*-{sources,javadoc}.jar', '!project/**'],
    };
  },
};

module.exports = [maven, gradle, sbt];
