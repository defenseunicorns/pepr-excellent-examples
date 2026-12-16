import 'dotenv/config';
import { program, Option } from 'commander';
import { resolve, basename } from 'node:path';
import { chdir } from 'node:process';
import { execSync, spawnSync } from 'node:child_process';
import { differ } from '../src/deps/differ';
import { writer } from '../src/deps/writer';
import { up, down } from '../src/cluster';
import { findUpSync } from 'find-up'
import { preparePeprUnderTest } from '../src/peprUnderTest'
import { copyFileSync, mkdirSync, rmSync } from 'fs';
import assert from 'node:assert';


const peprExcellentExamplesRepo = findUpSync('pepr-excellent-examples', {type: 'directory'});
if(!peprExcellentExamplesRepo){
  throw new Error('Could not find parent "pepr-excellent-examples" directory');
}

program.name('cli')
  .version('0.0.0', '-v, --version')
  .addOption(new Option('-m, --module <dir>', 'module path to run CLI within'))
  .hook('preAction', (cli) => {
    const opts = cli.opts()

    // change directory if run from outside helpers module
    if (opts.module) {
      chdir(opts.module)
      process.env.PWD = opts.module
    }
  })

program.command('env')
  .description('dump env')
  .action(async () => { console.log(process.env) })

program.command('deps')
  .description('sync module devDependencies with external package.json')
  .argument('<path>', 'path to package.json to sync deps against')
  .addOption(
    new Option('-w, --write', 'write changes to disk').default(false)
  )
  .action(async (path, opts) => {
    const updates = await differ(path)
    if (opts.write) {
      await writer(updates)
    } else {
      console.log(updates)
    }
  })

let restorePeprUnderTest = () => {};

program.command('test')
  .description('run tests')
  .addOption(
    new Option('-s, --suite <suite>', 'suite type')
      .choices(['unit', 'build', 'e2e', 'all'])
      .default('all')
  )
  .addOption(
      new Option(
      "-l, --local-package",
      "build & test the pepr cli package from a local copy of the pepr repo",
      ).conflicts('customPackage')
  )
  .addOption(
    new Option(
      "-c, --custom-package <package>",
      "test a specified pepr cli .tgz package",
    ).conflicts('localPackage')
  )
  .option(
      "-i, --image <image>",
      "pepr controller image under test"
  )
  .addOption(
    new Option(
      '-p, --passthru [passthru...]',
      'args to pass to test runner (e.g. --passthru=\'--testNamePattern="testName()"\')'
    )
  )
  .option(
    "-k, --kfc <package>",
    "test a specified kfc .tgz package"
  )
  .hook('preAction', (thisCommand) =>{
    // don't need to config pepr module/image overrides for unit testing
    if (thisCommand.opts().suite === "unit" ){ return }

    if (thisCommand.opts().customPackage){
      process.env.PEPR_PACKAGE = `${resolve(peprExcellentExamplesRepo, thisCommand.opts().customPackage)}`
      validateCustomPackage(peprExcellentExamplesRepo);
    }
    else if (thisCommand.opts().localPackage){
      process.env.PEPR_PACKAGE = buildLocalPepr(peprExcellentExamplesRepo)
    }
    if (thisCommand.opts().image){
      process.env.PEPR_IMAGE = thisCommand.opts().image
    }

    const prepared = preparePeprUnderTest(
      peprExcellentExamplesRepo,
      process.env.PEPR_PACKAGE,
      thisCommand.opts().kfc,
    );
    process.env.PEPR_SPEC = prepared.spec;
    restorePeprUnderTest = prepared.restore;

    try {
      printTestInfo();
    } catch (error) {
      if (process.env.CI !== 'true') restorePeprUnderTest();
      throw error;
    }
  })
  .action(async ({suite, passthru}) => {
    try{
      passthru = passthru || []
      switch (suite) {
        case 'unit':  testUnit(passthru)      ; break
        case 'build': testBuild(passthru)    ; break
        case 'e2e':   await testE2e(passthru) ; break
        case 'all':   await testAll(passthru) ; break
      }
    }
    finally{
      if(process.env.CI !== 'true') {
        restorePeprUnderTest();
      }
    }
  })


await program.parseAsync(process.argv);

function printTestInfo() {
    if (process.env.PEPR_PACKAGE) {
      console.log(`Pepr Build under test: ${execSync(`shasum ${process.env.PEPR_PACKAGE}`).toString()}`);
    } else {
      // PEPR_SPEC was resolved once in preAction ("pepr@<version>"); reuse it
      // rather than shelling out to `npx` again just to read the version.
      console.log(`Pepr Version under test: ${process.env.PEPR_SPEC}`);
    }
    if (process.env.PEPR_IMAGE) {
      console.log(`Pepr Image under test: ${execSync(`docker inspect --format="{{.Id}} {{.RepoTags}}" ${process.env.PEPR_IMAGE}`).toString()}`);
    }
}

function buildLocalPepr(outputDirectory: string) {
  const peprRepoLocation = findUpSync('pepr', { type: 'directory' });
  if(!peprRepoLocation){
    throw new Error('Could not find "pepr" repository. Unable to generate a local build.');
  }
  const peprBuild = 'pepr-0.0.0-development.tgz';
  const suppressOutput = process.env.DEBUG ? '' : ' > /dev/null 2>&1';
  execSync(`npm run build ${suppressOutput}`, { cwd: peprRepoLocation });
  copyFileSync(`${peprRepoLocation}/${peprBuild}`, `${outputDirectory}/${peprBuild}`)
  return `${outputDirectory}/${peprBuild}`;
}

function validateCustomPackage(parentDir: string) {
  try {
    mkdirSync(`${parentDir}/custom-package`, { recursive: true });
    execSync(`tar -xzf ${process.env.PEPR_PACKAGE} -C custom-package`, { cwd: parentDir }).toString();
    const npmInfo = execSync(`npm view --json custom-package/package/`, { cwd: parentDir }).toString();
    assert(npmInfo.includes('"name": "pepr"'));
    assert(npmInfo.includes('"pepr": "dist/cli.js"'));
  }
  catch {
    throw new Error(`Custom-Package (${process.env.PEPR_PACKAGE}) does not appear to be a pepr package, exiting.`);
  }
  finally {
    rmSync(`${parentDir}/custom-package`, { recursive: true, force: true });
  }
}

function testUnit(passthru) {
  spawnSync(
     
    "vitest", [
      "run",
      "--reporter", "verbose",
      ...passthru,
      "unit.test.ts",
    ],
    { stdio: 'inherit' }
  )
}

function testBuild(passthru) {
  const result = spawnSync(
    "vitest", [
      "run",
      "--reporter", "verbose",
      ...passthru,
      "build.test.ts",
    ],
    { stdio: 'inherit', cwd: process.env.PWD }
  )
  if (result.status !== 0) { throw result }
}

async function testE2e(passthru) {
  // k3d has a 32-char cluster name length limit
  const limit = 32
  const template = "pexex-*-e2e"
  let unique = basename(process.env.PWD).substring(0, limit - (template.length - 1))
  unique = unique.replace("_", "-")
  const cluster = template.replace("*", unique)

  /*
    Because the _helpers suite contains tests that create & destroy clusters (as
    part of execution) AS WELL AS those that expect a stable test cluster to
    pre-exist their execution, this block stages test invocations such that only
    a single test-owned cluster will exist at a given time.
  */
  if (process.env.INIT_CWD === process.env.PWD) {
    // run tests that create & destroy their own clusters
    const result = spawnSync(
      "vitest", [
        "run",
        "--reporter", "verbose",
        ...passthru,
         "src/cluster.e2e.test.ts",
      ],
      { stdio: 'inherit' }
    )
    if (result.status !== 0) { throw result }

    // long-lived test cluster
    try {
      await down(cluster)
      const kubeConfig = await up(cluster)

      // run tests that require a pre-existing cluster (and/or don't care)
      const result = spawnSync(
        "vitest", [
          "run",
          "--reporter", "verbose",
          ...passthru,
          "src/cluster.e2e.test.ts",
        ],
        {
          stdio: 'inherit',
          env: { ...process.env, KUBECONFIG: kubeConfig }
        }
      )
      if (result.status !== 0) { throw result }

    } finally { await down(cluster) }

  } else {
    try {
      await down(cluster)
      const kubeConfig = await up(cluster)

      // run tests that require a pre-existing cluster (and/or don't care)
      const result = spawnSync(
        "vitest", [
          "run",
          "--reporter", "verbose",
          ...passthru

        ],
        {
          stdio: 'inherit',
          env: { ...process.env, KUBECONFIG: kubeConfig },
          cwd: process.env.PWD,
        }
      )
      if (result.status !== 0) { throw result }

    } finally { await down(cluster) }
  }
}

async function testAll(passthru) {
  testUnit(passthru)
  await testE2e(passthru)
}
