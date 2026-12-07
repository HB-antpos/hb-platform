export interface AppNavigationMenuItem {
  routeName: string;
  titleKey: string;
  icon: string;
  permission?: string | null;
  order: number;
  /** 上班期间的临时权限带来的页面：下班或闭店后会从菜单消失，不写进本机菜单缓存。 */
  temporary?: boolean;
}
