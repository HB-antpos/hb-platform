using System.Net;
using System.Text;
using MimeKit.Text;

namespace BlazorApp.Api.Features.Mail;

/// <summary>
/// 把收到的 HTML 邮件正文清洗成可以放进 App 里显示的安全 HTML。采用白名单：
/// 只保留常见排版标签；所有属性一律丢掉，只有链接保留 href（仅 http / https / mailto）；
/// 脚本、样式、表单、iframe 等整段丢掉；<c>img</c> 一律不保留（外部图片会泄露「谁在什么时候打开了邮件」），只数个数提示用户。
/// 基于 MimeKit 自带的 HtmlTokenizer，不额外引入依赖。
/// </summary>
public static class MailHtmlSanitizer
{
    private static readonly HashSet<HtmlTagId> AllowedTags =
    [
        HtmlTagId.P, HtmlTagId.Br, HtmlTagId.Div, HtmlTagId.Span, HtmlTagId.B, HtmlTagId.Strong,
        HtmlTagId.I, HtmlTagId.EM, HtmlTagId.U, HtmlTagId.S, HtmlTagId.UL, HtmlTagId.OL, HtmlTagId.LI,
        HtmlTagId.A, HtmlTagId.Table, HtmlTagId.THead, HtmlTagId.TBody, HtmlTagId.TR,
        HtmlTagId.TD, HtmlTagId.TH, HtmlTagId.BlockQuote, HtmlTagId.Pre, HtmlTagId.Code,
        HtmlTagId.H1, HtmlTagId.H2, HtmlTagId.H3, HtmlTagId.H4, HtmlTagId.H5, HtmlTagId.H6, HtmlTagId.HR,
    ];

    // 这些标签连同里面的内容整段丢掉。
    private static readonly HashSet<HtmlTagId> DroppedWithContent =
    [
        HtmlTagId.Script, HtmlTagId.Style, HtmlTagId.Head, HtmlTagId.Title, HtmlTagId.Object,
        HtmlTagId.Embed, HtmlTagId.IFrame, HtmlTagId.Form, HtmlTagId.Select, HtmlTagId.TextArea,
        HtmlTagId.Applet, HtmlTagId.NoScript,
    ];

    public static (string Html, int BlockedImages) Sanitize(string? html)
    {
        if (string.IsNullOrWhiteSpace(html))
        {
            return (string.Empty, 0);
        }

        var output = new StringBuilder(html.Length);
        var blockedImages = 0;
        var skipTag = HtmlTagId.Unknown;
        var skipDepth = 0;

        using var reader = new StringReader(html);
        var tokenizer = new HtmlTokenizer(reader) { DecodeCharacterReferences = true };
        while (tokenizer.ReadNextToken(out var token))
        {
            switch (token)
            {
                case HtmlTagToken tag:
                    if (skipDepth > 0)
                    {
                        // 在被丢弃的块里：只数同名标签的嵌套层数，直到配平。
                        if (tag.Id == skipTag && !tag.IsEmptyElement)
                        {
                            skipDepth += tag.IsEndTag ? -1 : 1;
                        }

                        break;
                    }

                    if (!tag.IsEndTag && DroppedWithContent.Contains(tag.Id))
                    {
                        if (!tag.IsEmptyElement)
                        {
                            skipTag = tag.Id;
                            skipDepth = 1;
                        }

                        break;
                    }

                    if (tag.Id == HtmlTagId.Image)
                    {
                        if (!tag.IsEndTag)
                        {
                            blockedImages++;
                        }

                        break;
                    }

                    if (!AllowedTags.Contains(tag.Id))
                    {
                        break; // 未知标签：丢标签，保留里面的文字
                    }

                    WriteTag(output, tag);
                    break;

                case HtmlDataToken data when skipDepth == 0:
                    output.Append(WebUtility.HtmlEncode(data.Data));
                    break;

                // 注释、DOCTYPE、CDATA、脚本数据一律丢掉。
            }
        }

        return (output.ToString(), blockedImages);
    }

    // 换行的块级标签：转纯文字时在这些标签处断行。
    private static readonly HashSet<HtmlTagId> LineBreakTags =
    [
        HtmlTagId.Br, HtmlTagId.P, HtmlTagId.Div, HtmlTagId.TR, HtmlTagId.LI, HtmlTagId.BlockQuote, HtmlTagId.Pre,
        HtmlTagId.H1, HtmlTagId.H2, HtmlTagId.H3, HtmlTagId.H4, HtmlTagId.H5, HtmlTagId.H6, HtmlTagId.HR,
    ];

    /// <summary>
    /// 把 HTML 邮件转成纯文字（只有 HTML 版本的邮件用）：脚本 / 样式整段丢掉，块级标签处换行，连续空行压成一行。
    /// 员工 App 目前只显示文字，不加载网页，所以不会有外部图片或脚本被执行。
    /// </summary>
    public static string ToPlainText(string? html)
    {
        if (string.IsNullOrWhiteSpace(html))
        {
            return string.Empty;
        }

        var output = new StringBuilder(html.Length / 2);
        var skipTag = HtmlTagId.Unknown;
        var skipDepth = 0;
        using var reader = new StringReader(html);
        var tokenizer = new HtmlTokenizer(reader) { DecodeCharacterReferences = true };
        while (tokenizer.ReadNextToken(out var token))
        {
            if (token is HtmlTagToken tag)
            {
                if (skipDepth > 0)
                {
                    if (tag.Id == skipTag && !tag.IsEmptyElement)
                    {
                        skipDepth += tag.IsEndTag ? -1 : 1;
                    }

                    continue;
                }

                if (!tag.IsEndTag && DroppedWithContent.Contains(tag.Id) && !tag.IsEmptyElement)
                {
                    skipTag = tag.Id;
                    skipDepth = 1;
                    continue;
                }

                if (LineBreakTags.Contains(tag.Id))
                {
                    output.Append('\n');
                }
            }
            else if (token is HtmlDataToken data && skipDepth == 0)
            {
                output.Append(data.Data);
            }
        }

        // 行内空白压成一个空格、去掉每行首尾空白，再把 3 个以上的连续换行压成 2 个。
        var lines = output.ToString().Replace("\r", string.Empty).Split('\n')
            .Select(line => System.Text.RegularExpressions.Regex.Replace(line, @"[ \t\u00A0]+", " ").Trim());
        return System.Text.RegularExpressions.Regex.Replace(string.Join('\n', lines), @"\n{3,}", "\n\n").Trim();
    }

    private static void WriteTag(StringBuilder output, HtmlTagToken tag)
    {
        var name = tag.Name.ToLowerInvariant();
        if (tag.IsEndTag)
        {
            if (tag.Id is not (HtmlTagId.Br or HtmlTagId.HR))
            {
                output.Append("</").Append(name).Append('>');
            }

            return;
        }

        output.Append('<').Append(name);
        if (tag.Id == HtmlTagId.A)
        {
            var href = tag.Attributes.FirstOrDefault(a => a.Id == HtmlAttributeId.Href)?.Value?.Trim();
            if (IsSafeHref(href))
            {
                output.Append(" href=\"").Append(WebUtility.HtmlEncode(href)).Append("\" rel=\"noopener noreferrer\"");
            }
        }

        output.Append(tag.Id is HtmlTagId.Br or HtmlTagId.HR ? " />" : ">");
    }

    private static bool IsSafeHref(string? href) =>
        !string.IsNullOrEmpty(href)
        && (href.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
            || href.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
            || href.StartsWith("mailto:", StringComparison.OrdinalIgnoreCase));
}
