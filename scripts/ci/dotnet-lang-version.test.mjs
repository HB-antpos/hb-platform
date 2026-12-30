import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  auditDotnetLangVersion,
  isGuardedFramework,
  parseLangVersions,
  parseTargetFrameworks,
} from './dotnet-lang-version.mjs'

const project = (body) => `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n${body}\n  </PropertyGroup>\n</Project>`

test('只有 net10.0 及以上的目标框架要固定语言版本', () => {
  for (const framework of ['net10.0', 'net10.0-windows', 'net11.0', 'net12.0-android']) {
    assert.equal(isGuardedFramework(framework), true, framework)
  }
  for (const framework of ['net8.0', 'net8.0-windows', 'net9.0', 'netstandard2.0', 'net48', '$(HostFramework)']) {
    assert.equal(isGuardedFramework(framework), false, framework)
  }
})

test('解析目标框架和 LangVersion，注释掉的不算', () => {
  const xml = project(`
    <TargetFrameworks>net8.0; net10.0</TargetFrameworks>
    <!-- <LangVersion>13</LangVersion> -->
    <LangVersion Condition="'$(TargetFramework)' == 'net10.0'">13</LangVersion>`)
  assert.deepEqual(parseTargetFrameworks(xml), ['net8.0', 'net10.0'])
  assert.deepEqual(parseLangVersions(xml), [
    { condition: "'$(TargetFramework)' == 'net10.0'", groupCondition: null, value: '13' },
  ])
})

test('单目标项目写了 LangVersion 13 通过，没写或写成别的值都报错', () => {
  const ok = auditDotnetLangVersion([
    { path: 'A.csproj', xml: project('<TargetFramework>net10.0</TargetFramework>\n<LangVersion>13</LangVersion>') },
  ])
  assert.deepEqual(ok.errors, [])
  assert.deepEqual(ok.guardedProjects, ['A.csproj'])

  const missing = auditDotnetLangVersion([
    { path: 'B.csproj', xml: project('<TargetFramework>net10.0</TargetFramework>') },
  ])
  assert.equal(missing.errors.length, 1)
  assert.match(missing.errors[0], /^B\.csproj: 目标框架 net10\.0 没有固定 <LangVersion>13<\/LangVersion>。/)
  assert.match(missing.errors[0], /SqlSugar/)

  for (const value of ['14', 'latest', 'preview', 'default', '']) {
    const wrong = auditDotnetLangVersion([
      {
        path: 'C.csproj',
        xml: project(`<TargetFramework>net10.0</TargetFramework>\n<LangVersion>${value}</LangVersion>`),
      },
    ])
    assert.equal(wrong.errors.length, 1, value)
    assert.match(wrong.errors[0], /必须是 13/)
  }
})

test('多目标项目要给 net10.0 单独固定，net8.0 那一份不用管', () => {
  const conditional = auditDotnetLangVersion([
    {
      path: 'Shared.csproj',
      xml: project(
        `<TargetFrameworks>net8.0;net10.0</TargetFrameworks>\n<LangVersion Condition="'$(TargetFramework)' == 'net10.0'">13</LangVersion>`,
      ),
    },
  ])
  assert.deepEqual(conditional.errors, [])

  const onlyForNet8 = auditDotnetLangVersion([
    {
      path: 'Shared.csproj',
      xml: project(
        `<TargetFrameworks>net8.0;net10.0</TargetFrameworks>\n<LangVersion Condition="'$(TargetFramework)' == 'net8.0'">13</LangVersion>`,
      ),
    },
  ])
  assert.equal(onlyForNet8.errors.length, 1)
  assert.match(onlyForNet8.errors[0], /目标框架 net10\.0 没有固定/)

  // 不带条件的 13 被带条件的别的值盖掉，同样算没固定住。
  const overridden = auditDotnetLangVersion([
    {
      path: 'Shared.csproj',
      xml: project(
        `<TargetFrameworks>net8.0;net10.0</TargetFrameworks>\n<LangVersion>13</LangVersion>\n<LangVersion Condition="'$(TargetFramework)' == 'net10.0'">latest</LangVersion>`,
      ),
    },
  ])
  assert.equal(overridden.errors.length, 1)
  assert.match(overridden.errors[0], /LangVersion 是「latest」/)
})

test('看不懂的条件按没写处理，不放过', () => {
  const elementCondition = auditDotnetLangVersion([
    {
      path: 'D.csproj',
      xml: project(
        `<TargetFramework>net10.0</TargetFramework>\n<LangVersion Condition="'$(Configuration)' == 'Release'">13</LangVersion>`,
      ),
    },
  ])
  assert.equal(elementCondition.errors.length, 2)
  assert.match(elementCondition.errors[0], /这个检查看不懂/)
  assert.match(elementCondition.errors[1], /没有固定/)

  const groupCondition = auditDotnetLangVersion([
    {
      path: 'E.csproj',
      xml:
        '<Project Sdk="Microsoft.NET.Sdk">\n' +
        '  <PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup>\n' +
        `  <PropertyGroup Condition="'$(OS)' == 'Windows_NT'"><LangVersion>13</LangVersion></PropertyGroup>\n` +
        '</Project>',
    },
  ])
  assert.equal(groupCondition.errors.length, 2)
  assert.match(groupCondition.errors[0], /这个检查看不懂/)
})

test('net8.0 和 net8.0-windows 的项目不在检查范围', () => {
  const result = auditDotnetLangVersion([
    { path: 'Wpf.csproj', xml: project('<TargetFramework>net8.0-windows</TargetFramework>') },
    { path: 'Old.csproj', xml: project('<TargetFramework>net8.0</TargetFramework>\n<LangVersion>latest</LangVersion>') },
  ])
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.guardedProjects, [])
})

test('仓库里目标框架 net10.0 及以上的项目都把语言版本固定在 C# 13', () => {
  const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url))
  const tracked = execFileSync('git', ['ls-files', '-z', '--', '*.csproj'], { cwd: repositoryRoot })
    .toString('utf8')
    .split('\0')
    .filter((path) => path.length > 0 && existsSync(join(repositoryRoot, path)))
  const result = auditDotnetLangVersion(
    tracked.map((path) => ({ path, xml: readFileSync(join(repositoryRoot, path), 'utf8') })),
  )

  assert.deepEqual(result.errors, [])
  // 防止清单为空时假绿：用 SqlSugar 查库的两个服务必须真的被检查到。
  for (const required of [
    'services/backend/BlazorApp.Api/BlazorApp.Api.csproj',
    'apps/pos-wpf/src/Hbpos.Api/Hbpos.Api.csproj',
  ]) {
    assert.ok(result.guardedProjects.includes(required), `没有检查到 ${required}`)
  }
})
