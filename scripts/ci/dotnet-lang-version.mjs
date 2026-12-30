// 关键逻辑：目标框架是 net10.0 及以上的 .NET 项目，必须在自己的 csproj 里把语言版本固定在 C# 13。
//
// 为什么：net10.0 默认用 C# 14。C# 14 会把表达式树里的「数组.Contains(x)」从 Enumerable.Contains
// 改绑到 MemoryExtensions.Contains（先把数组隐式转成 ReadOnlySpan）。源代码一个字不用动、编译也不报错，
// 但 SqlSugar 是靠方法名把表达式翻译成 SQL 的：
// - SqlSugarCore 5.1.4.151（POS API）遇到它直接抛「拉姆达解析不支持当前函数op_Implicit」；
// - SqlSugarCore 5.1.4.198（主后台）对 int?[] 不报错，却把 IN (1,3,4) 翻成 LIKE，报表悄悄查出错的数。
// 2026-12-30 只改目标框架、不固定语言版本时，17,438 个后端测试里有 300 个失败。
//
// 为什么写在每个 csproj 里、不放仓库根的 Directory.Build.props：Docker 的构建上下文不带仓库根，
// 镜像里编出来的程序读不到它。
//
// 什么时候可以放开：SqlSugar 升到能正确翻译新写法的版本，并重新核对过生成的 SQL 之后；届时同步改这里。

export const GUARDED_MIN_MAJOR = 10
export const REQUIRED_LANG_VERSION = '13'

const REASON =
  `net${GUARDED_MIN_MAJOR}.0 起默认用 C# 14，会改写表达式树里的「数组.Contains(x)」，` +
  'SqlSugar 会报错或悄悄生成错误的 SQL。新建项目也要写这一行，详见 scripts/ci/dotnet-lang-version.mjs 开头的说明。'

function stripXmlComments(projectXml) {
  return projectXml.replace(/<!--[\s\S]*?-->/g, '')
}

export function parseTargetFrameworks(projectXml) {
  const frameworks = new Set()
  const pattern = /<TargetFrameworks?(?:\s[^>]*)?>([^<]*)<\/TargetFrameworks?>/g
  for (const match of stripXmlComments(projectXml).matchAll(pattern)) {
    for (const framework of match[1].split(';')) {
      const trimmed = framework.trim()
      if (trimmed.length > 0) {
        frameworks.add(trimmed)
      }
    }
  }
  return [...frameworks]
}

// 逐个 PropertyGroup 找 LangVersion，同时记下它自己和所在分组上的 Condition。
export function parseLangVersions(projectXml) {
  const entries = []
  const groupPattern = /<PropertyGroup(\s[^>]*)?>([\s\S]*?)<\/PropertyGroup>/g
  const langVersionPattern = /<LangVersion(\s[^>]*)?>([^<]*)<\/LangVersion>/g
  const conditionPattern = /\bCondition\s*=\s*"([^"]*)"/
  for (const group of stripXmlComments(projectXml).matchAll(groupPattern)) {
    const groupCondition = conditionPattern.exec(group[1] ?? '')?.[1] ?? null
    for (const match of group[2].matchAll(langVersionPattern)) {
      entries.push({
        condition: conditionPattern.exec(match[1] ?? '')?.[1] ?? null,
        groupCondition,
        value: match[2].trim(),
      })
    }
  }
  return entries
}

export function isGuardedFramework(framework) {
  // net10.0、net10.0-windows、net11.0 … 都算；net8.0、net8.0-windows、netstandard2.0、net48 不算。
  const match = /^net(\d+)\.\d+(?:-.+)?$/.exec(framework)
  return match !== null && Number(match[1]) >= GUARDED_MIN_MAJOR
}

function conditionForFramework(framework) {
  return `'$(TargetFramework)'=='${framework}'`
}

export function auditDotnetLangVersion(projects) {
  const errors = []
  const guardedProjects = []

  for (const { path, xml } of projects) {
    const guardedFrameworks = parseTargetFrameworks(xml).filter(isGuardedFramework)
    if (guardedFrameworks.length === 0) {
      continue
    }
    guardedProjects.push(path)

    const langVersions = parseLangVersions(xml)
    // 看不懂的条件一律当成没写，宁可误报也不放过：只认「不带条件」和「'$(TargetFramework)' == '<目标框架>'」两种写法。
    const unreadable = langVersions.filter(
      (entry) =>
        entry.groupCondition !== null ||
        (entry.condition !== null && !/^'\$\(TargetFramework\)'=='[^']+'$/.test(entry.condition.replace(/\s+/g, ''))),
    )
    for (const entry of unreadable) {
      errors.push(
        `${path}: LangVersion 的条件「${entry.groupCondition ?? entry.condition}」这个检查看不懂。` +
          `请把 LangVersion 写在不带条件的 PropertyGroup 里，条件只用 '$(TargetFramework)' == '<目标框架>' 这种写法。`,
      )
    }
    const readable = langVersions.filter((entry) => !unreadable.includes(entry))

    for (const framework of guardedFrameworks) {
      const expectedCondition = conditionForFramework(framework)
      const applicable = readable.filter(
        (entry) => entry.condition === null || entry.condition.replace(/\s+/g, '') === expectedCondition,
      )
      if (applicable.length === 0) {
        errors.push(
          `${path}: 目标框架 ${framework} 没有固定 <LangVersion>${REQUIRED_LANG_VERSION}</LangVersion>。${REASON}`,
        )
        continue
      }
      const wrong = applicable.find((entry) => entry.value !== REQUIRED_LANG_VERSION)
      if (wrong !== undefined) {
        errors.push(
          `${path}: 目标框架 ${framework} 的 LangVersion 是「${wrong.value}」，必须是 ${REQUIRED_LANG_VERSION}。${REASON}`,
        )
      }
    }
  }

  return { errors, guardedProjects }
}
