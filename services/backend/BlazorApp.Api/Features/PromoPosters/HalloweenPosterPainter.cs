namespace BlazorApp.Api.Features.PromoPosters;

internal static class HalloweenPosterPainter
{
    internal static SeasonalPosterLayout.Tokens For(PromoPosterSize size, bool landscape = false) => SeasonalPosterLayout.For(size, landscape);
    internal static void Paint(PosterCanvas canvas, PromoPosterSpec spec) => SeasonalPosterLayout.Paint(canvas, spec, halloween: true);
}
