namespace BlazorApp.Shared.DTOs
{
    /// <summary>
    /// 导航菜单节点
    /// </summary>
    public class NavigationMenuDto
    {
        public string Path { get; set; } = string.Empty;
        public string TitleKey { get; set; } = string.Empty;
        public string Icon { get; set; } = string.Empty;
        public string? Permission { get; set; }
        public bool RequireAdmin { get; set; }
        /// <summary>
        /// 精确权限节点标记。为 true 时仅按精确权限代码判定可见性，不展开别名。
        /// </summary>
        public bool RequireExactPermission { get; set; }
        /// <summary>
        /// 任一权限即可见。用于一个菜单页承载多个独立授权标签的场景（如进货销量分析），
        /// 仅在 Permission 为空时生效，现有单权限节点不受影响。
        /// </summary>
        public List<string>? AnyPermissions { get; set; }
        public List<NavigationMenuDto>? Children { get; set; }
    }

    /// <summary>
    /// Expo app 底部导航节点
    /// </summary>
    public class AppNavigationMenuDto
    {
        public string RouteName { get; set; } = string.Empty;
        public string TitleKey { get; set; } = string.Empty;
        public string Icon { get; set; } = string.Empty;
        public string? Permission { get; set; }
        public int Order { get; set; }

        /// <summary>靠店长的临时授权才出现的页面；正式权限的页面为 null（不输出），旧版 App 拿到的菜单不变。</summary>
        public bool? Temporary { get; set; }
    }
}
