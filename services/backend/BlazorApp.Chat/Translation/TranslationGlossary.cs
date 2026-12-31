using System.Text;

namespace BlazorApp.Chat.Translation;

/// <summary>
/// 固定译法。自带一份，服务器上可以再放一个文件加词或改词（同一个中文词以服务器上的为准），重启生效。
/// </summary>
internal sealed class TranslationGlossary
{
    private const string BuiltInResource = "translation/glossary.txt";

    private readonly List<string> _warnings = [];
    private readonly Dictionary<string, string> _terms = new(StringComparer.Ordinal);

    private TranslationGlossary()
    {
    }

    /// <summary>中文词和它的英文。</summary>
    public IReadOnlyDictionary<string, string> Terms => _terms;

    /// <summary>服务器上那份有没有读到、哪几行写错了。词表有问题只提醒，不能因为它让群聊起不来。</summary>
    public IReadOnlyList<string> Warnings => _warnings;

    /// <param name="path">服务器上那份文件的位置；空，或者文件不存在，就只用自带的。</param>
    public static TranslationGlossary Load(string? path)
    {
        var glossary = new TranslationGlossary();
        using (var stream = typeof(TranslationGlossary).Assembly.GetManifestResourceStream(BuiltInResource)
                            ?? throw new InvalidOperationException("程序里没有带上翻译词表。"))
        using (var reader = new StreamReader(stream, Encoding.UTF8))
        {
            glossary.Add(reader.ReadToEnd().Split('\n'));
        }

        if (string.IsNullOrWhiteSpace(path) || !File.Exists(path))
        {
            return glossary;
        }

        try
        {
            glossary.Add(File.ReadAllLines(path, Encoding.UTF8));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            glossary._warnings.Add("服务器上的翻译词表读不了，先用自带的");
        }

        return glossary;
    }

    /// <summary>把词表接在对 Claude 的要求后面。</summary>
    public string AppendTo(string rules)
    {
        var prompt = new StringBuilder(rules)
            .Append("\n\nStore terms. Use these whenever the term comes up, adjusted to fit the grammar of the sentence:\n\n");
        foreach (var (chinese, english) in _terms)
        {
            prompt.Append("- ").Append(chinese).Append(" = ").Append(english).Append('\n');
        }

        return prompt.ToString();
    }

    private void Add(IReadOnlyList<string> lines)
    {
        for (var index = 0; index < lines.Count; index++)
        {
            var line = lines[index].Trim();
            if (line.Length == 0 || line.StartsWith('#'))
            {
                continue;
            }

            var separator = line.IndexOf('=');
            var chinese = separator < 0 ? "" : line[..separator].Trim();
            var english = separator < 0 ? "" : line[(separator + 1)..].Trim();
            if (chinese.Length is 0 or > 50 || english.Length is 0 or > 100)
            {
                _warnings.Add($"服务器上的翻译词表第 {index + 1} 行没看懂，跳过了；要写成「中文=英文」");
                continue;
            }

            _terms[chinese] = english;
        }
    }
}
