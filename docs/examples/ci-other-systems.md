# Example: scan for secrets in GitLab CI, Jenkins, CircleCI and Bitbucket Pipelines

The [GitHub Action](../github-action.md) only runs on GitHub. On any other CI system you run the same check with the command line: `zn-gate scan` reads the files of the checkout, prints what it found and exits with a code the system reads. This page has one short recipe for each of four systems. Each one does the same three things:

1. Install `zn-gate` at an exact version (`npx --yes zn-gate@1.18.0`), so a new release cannot change what your job runs.
2. Write the report as JSON to `zn-report.json` and keep it with the build.
3. Run the scan again for the build to pass or fail on. It prints the report in the log and exits `0` when nothing was found.

The scan runs on the build machine, sends nothing anywhere and needs no account. The folder and every value on this page are made up. For every option of the command, see [scan](../cli.md#scan).

## What the scan reads

A folder scan reads documents, configuration, prompt templates and key files: `.md`, `.txt`, `.prompt`, `.json`, `.yaml`, `.yml`, `.toml`, `.env`, `.pem` and `.key`. Source code is not read unless you add `--all`. The files it leaves out are listed in the report: see [what the scan reads](ci-secret-scan-gate.md#what-the-scan-reads). It knows nothing about git, so it checks the files of the checkout, not the history or the diff of a branch.

## How the build fails

The same exit codes apply on every system, and a build fails on any code other than `0`:

| Code | Meaning |
|---|---|
| `0` | Nothing found, and every file that matched was read. The build passes. |
| `1` | Something was found, or the path does not exist. The build fails. |
| `2` | The command was used wrongly, for example an unknown `--format`. The build fails. |
| `3` | The result does not cover everything: no file was read, or a file or folder that should have been read was not. The build fails. |

See [exit codes](../exit-codes.md). To accept files the scan could not read, add `--allow-partial` to the second command.

The JSON command ends with `|| true` on purpose: it only saves the report, and the second command, which has no `|| true`, decides the result. If the JSON command fails for a reason other than a finding, the second one fails the same way.

## Read the report

The text report is in the job log. The JSON report has the counts and one entry for each finding, with the file, the line and the rule, and a redacted copy of the line. The value of a secret is never printed. This command lists the findings of a downloaded report (it needs `jq`):

```bash
jq -r '.threats[] | "\(.file):\(.line)  \(.rule)"' zn-report.json
```

For a file with a made-up AWS key it prints:

```text
settings.txt:1  secret:aws_access_key
```

If a secret is found, treat it as leaked: rotate it first, then remove it from the file. See [if a secret is found](ci-secret-scan-gate.md#if-a-secret-is-found).

## GitLab CI

Add this job to `.gitlab-ci.yml`. It runs in the `node:22` image, for merge requests and for the default branch:

```yaml
zn-gate-scan:
  stage: test
  image: node:22
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  script:
    - npx --yes zn-gate@1.18.0 scan . --format json > zn-report.json || true
    - npx --yes zn-gate@1.18.0 scan .
  artifacts:
    when: always
    paths:
      - zn-report.json
    expire_in: 1 week
```

`artifacts: when: always` keeps `zn-report.json` when the job fails, which is when you need it. Download it from the job page.

## Jenkins (declarative pipeline)

Save this as `Jenkinsfile` at the root of the repository. It runs on any agent that has Node.js 18 or later and npm, so install them on the agent or use a label that has them (the Docker agent option works too, but give it a home folder that npm can write to):

```groovy
pipeline {
  agent any
  options {
    timeout(time: 10, unit: 'MINUTES')
  }
  stages {
    stage('Scan for secrets') {
      steps {
        sh 'npx --yes zn-gate@1.18.0 scan . --format json > zn-report.json || true'
        sh 'npx --yes zn-gate@1.18.0 scan .'
      }
    }
  }
  post {
    always {
      archiveArtifacts artifacts: 'zn-report.json', allowEmptyArchive: true
    }
  }
}
```

A `sh` step fails the build when its command exits with a code other than `0`. The `post` section runs whatever the result, so the report is archived on a failed build too. Open it from the build page, under Build Artifacts.

## CircleCI

Save this as `.circleci/config.yml`. The report is stored before the scan that decides the result, because a step that follows a failed step does not run:

```yaml
version: 2.1

jobs:
  zn-gate-scan:
    docker:
      - image: cimg/node:22.12
    steps:
      - checkout
      - run:
          name: Write the JSON report
          command: npx --yes zn-gate@1.18.0 scan . --format json > zn-report.json || true
      - store_artifacts:
          path: zn-report.json
      - run:
          name: Scan for secrets
          command: npx --yes zn-gate@1.18.0 scan .

workflows:
  scan:
    jobs:
      - zn-gate-scan
```

Open the report from the Artifacts tab of the job.

## Bitbucket Pipelines

Add this to `bitbucket-pipelines.yml`. It runs for every pull request and for pushes to the main branch:

```yaml
image: node:22

pipelines:
  pull-requests:
    '**':
      - step:
          name: Scan for secrets
          script:
            - npx --yes zn-gate@1.18.0 scan . --format json > zn-report.json || true
            - npx --yes zn-gate@1.18.0 scan .
          artifacts:
            - zn-report.json
  branches:
    main:
      - step:
          name: Scan for secrets
          script:
            - npx --yes zn-gate@1.18.0 scan . --format json > zn-report.json || true
            - npx --yes zn-gate@1.18.0 scan .
          artifacts:
            - zn-report.json
```

Change `main` to the name of your main branch. The text report is always in the log of the step; use that when a step fails, because a failed step may not keep its artifacts.

## What was run

RUN_RESULTS

## More

- [Fail a CI job when `scan` finds a secret](ci-secret-scan-gate.md), the same check in GitHub Actions
- [GitHub Action](../github-action.md), every input and output of the Action
- [scan](../cli.md#scan), the reference with every option
- [Exit codes](../exit-codes.md), one page with the code of every command
