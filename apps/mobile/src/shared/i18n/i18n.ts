import wpfVersionsZh from "@/locales/zh/wpfVersions.json";
import wpfVersionsEn from "@/locales/en/wpfVersions.json";
import appDownloadsZh from "@/locales/zh/appDownloads.json";
import appDownloadsEn from "@/locales/en/appDownloads.json";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import commonEn from "@/locales/en/common.json";
import attendanceEn from "@/locales/en/screens/attendance.json";
import cartEn from "@/locales/en/screens/cart.json";
import domesticPurchaseEn from "@/locales/en/screens/domesticPurchase.json";
import deviceManagementEn from "@/locales/en/screens/deviceManagement.json";
import employeeProfileEn from "@/locales/en/screens/employeeProfile.json";
import employeeProfileReviewEn from "@/locales/en/screens/employeeProfileReview.json";
import minorEmploymentEn from "@/locales/en/screens/minorEmployment.json";
import homeEn from "@/locales/en/screens/home.json";
import installmentOrdersEn from "@/locales/en/screens/installmentOrders.json";
import localSupplierInvoicesEn from "@/locales/en/screens/localSupplierInvoices.json";
import loginEn from "@/locales/en/screens/login.json";
import ordersEn from "@/locales/en/screens/orders.json";
import advertisementsEn from "@/locales/en/screens/advertisements.json";
import promotionsEn from "@/locales/en/screens/promotions.json";
import productQueryEn from "@/locales/en/screens/productQuery.json";
import productInsightsEn from "@/locales/en/screens/productInsights.json";
import priceUpdatesEn from "@/locales/en/screens/priceUpdates.json";
import warehouseProductInsightsEn from "@/locales/en/screens/warehouseProductInsights.json";
import warehousePickingEn from "@/locales/en/screens/warehousePicking.json";
import packingEn from "@/locales/en/screens/packing.json";
import seasonalProductInsightsEn from "@/locales/en/screens/seasonalProductInsights.json";
import containerNewProductsEn from "@/locales/en/screens/containerNewProducts.json";
import containerDetailEn from "@/locales/en/screens/containerDetail.json";
import appInstallEn from "@/locales/en/screens/appInstall.json";
import salesOrdersEn from "@/locales/en/screens/salesOrders.json";
import legacyEmployeeLogsEn from "@/locales/en/screens/legacyEmployeeLogs.json";
import preorderEn from "@/locales/en/screens/preorder.json";
import supplyNoticeEn from "@/locales/en/screens/supplyNotice.json";
import seasonalCardsEn from "@/locales/en/screens/seasonalCards.json";
import settingsEn from "@/locales/en/screens/settings.json";
import storeVouchersEn from "@/locales/en/screens/storeVouchers.json";
import storeCashEn from "@/locales/en/screens/storeCash.json";
import storeInventoryEn from "@/locales/en/screens/storeInventory.json";
import storeStocktakeEn from "@/locales/en/screens/storeStocktake.json";
import storeStockAdjustEn from "@/locales/en/screens/storeStockAdjust.json";
import storeReorderEn from "@/locales/en/screens/storeReorder.json";
import posSettingsEn from "@/locales/en/screens/posSettings.json";
import chatEn from "@/locales/en/screens/chat.json";
import posMessagesEn from "@/locales/en/screens/posMessages.json";
import mailEn from "@/locales/en/screens/mail.json";
import deviceAgentEn from "@/locales/en/screens/deviceAgent.json";
import deviceAgentPolicyEn from "@/locales/en/screens/deviceAgentPolicy.json";
import dailyClosesEn from "@/locales/en/screens/dailyCloses.json";
import pricingStrategiesEn from "@/locales/en/screens/pricingStrategies.json";
import specialProductCategoriesEn from "@/locales/en/screens/specialProductCategories.json";
import faceMatchEn from "@/locales/en/screens/faceMatch.json";
import trafficStatsEn from "@/locales/en/screens/trafficStats.json";
import staffNoticesEn from "@/locales/en/screens/staffNotices.json";
import attendanceLeaveEn from "@/locales/en/screens/attendanceLeave.json";
import attendanceHoursEn from "@/locales/en/screens/attendanceHours.json";
import payslipsEn from "@/locales/en/screens/payslips.json";
import notificationsEn from "@/locales/en/screens/notifications.json";
import pushEn from "@/locales/en/screens/push.json";
import userManagementEn from "@/locales/en/screens/userManagement.json";
import peoplePosEn from "@/locales/en/screens/peoplePos.json";
import peopleEn from "@/locales/en/screens/people.json";
import peopleFormEn from "@/locales/en/screens/peopleForm.json";
import peopleDetailEn from "@/locales/en/screens/peopleDetail.json";
import peopleProfilesEn from "@/locales/en/screens/peopleProfiles.json";
import peopleAccessEn from "@/locales/en/screens/peopleAccess.json";
import cashRegisterUsersEn from "@/locales/en/screens/cashRegisterUsers.json";
import peopleRolesEn from "@/locales/en/screens/peopleRoles.json";
import warehouseEn from "@/locales/en/screens/warehouse.json";
import temporaryAccessEn from "@/locales/en/screens/temporaryAccess.json";
import workbenchEn from "@/locales/en/screens/workbench.json";
import accountSwitchEn from "@/locales/en/screens/accountSwitch.json";
import employeeAvatarEn from "@/locales/en/screens/employeeAvatar.json";
import networkTestEn from "@/locales/en/screens/networkTest.json";
import commonZh from "@/locales/zh/common.json";
import attendanceZh from "@/locales/zh/screens/attendance.json";
import cartZh from "@/locales/zh/screens/cart.json";
import domesticPurchaseZh from "@/locales/zh/screens/domesticPurchase.json";
import deviceManagementZh from "@/locales/zh/screens/deviceManagement.json";
import employeeProfileZh from "@/locales/zh/screens/employeeProfile.json";
import employeeProfileReviewZh from "@/locales/zh/screens/employeeProfileReview.json";
import minorEmploymentZh from "@/locales/zh/screens/minorEmployment.json";
import homeZh from "@/locales/zh/screens/home.json";
import installmentOrdersZh from "@/locales/zh/screens/installmentOrders.json";
import localSupplierInvoicesZh from "@/locales/zh/screens/localSupplierInvoices.json";
import loginZh from "@/locales/zh/screens/login.json";
import ordersZh from "@/locales/zh/screens/orders.json";
import advertisementsZh from "@/locales/zh/screens/advertisements.json";
import promotionsZh from "@/locales/zh/screens/promotions.json";
import productQueryZh from "@/locales/zh/screens/productQuery.json";
import productInsightsZh from "@/locales/zh/screens/productInsights.json";
import priceUpdatesZh from "@/locales/zh/screens/priceUpdates.json";
import warehouseProductInsightsZh from "@/locales/zh/screens/warehouseProductInsights.json";
import warehousePickingZh from "@/locales/zh/screens/warehousePicking.json";
import packingZh from "@/locales/zh/screens/packing.json";
import seasonalProductInsightsZh from "@/locales/zh/screens/seasonalProductInsights.json";
import containerNewProductsZh from "@/locales/zh/screens/containerNewProducts.json";
import containerDetailZh from "@/locales/zh/screens/containerDetail.json";
import appInstallZh from "@/locales/zh/screens/appInstall.json";
import salesOrdersZh from "@/locales/zh/screens/salesOrders.json";
import legacyEmployeeLogsZh from "@/locales/zh/screens/legacyEmployeeLogs.json";
import preorderZh from "@/locales/zh/screens/preorder.json";
import supplyNoticeZh from "@/locales/zh/screens/supplyNotice.json";
import seasonalCardsZh from "@/locales/zh/screens/seasonalCards.json";
import settingsZh from "@/locales/zh/screens/settings.json";
import storeVouchersZh from "@/locales/zh/screens/storeVouchers.json";
import storeCashZh from "@/locales/zh/screens/storeCash.json";
import storeInventoryZh from "@/locales/zh/screens/storeInventory.json";
import storeStocktakeZh from "@/locales/zh/screens/storeStocktake.json";
import storeStockAdjustZh from "@/locales/zh/screens/storeStockAdjust.json";
import storeReorderZh from "@/locales/zh/screens/storeReorder.json";
import posSettingsZh from "@/locales/zh/screens/posSettings.json";
import chatZh from "@/locales/zh/screens/chat.json";
import posMessagesZh from "@/locales/zh/screens/posMessages.json";
import mailZh from "@/locales/zh/screens/mail.json";
import deviceAgentZh from "@/locales/zh/screens/deviceAgent.json";
import deviceAgentPolicyZh from "@/locales/zh/screens/deviceAgentPolicy.json";
import dailyClosesZh from "@/locales/zh/screens/dailyCloses.json";
import pricingStrategiesZh from "@/locales/zh/screens/pricingStrategies.json";
import specialProductCategoriesZh from "@/locales/zh/screens/specialProductCategories.json";
import faceMatchZh from "@/locales/zh/screens/faceMatch.json";
import trafficStatsZh from "@/locales/zh/screens/trafficStats.json";
import staffNoticesZh from "@/locales/zh/screens/staffNotices.json";
import attendanceLeaveZh from "@/locales/zh/screens/attendanceLeave.json";
import attendanceHoursZh from "@/locales/zh/screens/attendanceHours.json";
import payslipsZh from "@/locales/zh/screens/payslips.json";
import notificationsZh from "@/locales/zh/screens/notifications.json";
import pushZh from "@/locales/zh/screens/push.json";
import userManagementZh from "@/locales/zh/screens/userManagement.json";
import peoplePosZh from "@/locales/zh/screens/peoplePos.json";
import peopleZh from "@/locales/zh/screens/people.json";
import peopleFormZh from "@/locales/zh/screens/peopleForm.json";
import peopleDetailZh from "@/locales/zh/screens/peopleDetail.json";
import peopleProfilesZh from "@/locales/zh/screens/peopleProfiles.json";
import peopleAccessZh from "@/locales/zh/screens/peopleAccess.json";
import cashRegisterUsersZh from "@/locales/zh/screens/cashRegisterUsers.json";
import peopleRolesZh from "@/locales/zh/screens/peopleRoles.json";
import warehouseZh from "@/locales/zh/screens/warehouse.json";
import temporaryAccessZh from "@/locales/zh/screens/temporaryAccess.json";
import workbenchZh from "@/locales/zh/screens/workbench.json";
import accountSwitchZh from "@/locales/zh/screens/accountSwitch.json";
import employeeAvatarZh from "@/locales/zh/screens/employeeAvatar.json";
import networkTestZh from "@/locales/zh/screens/networkTest.json";
import { getStoredLanguage, setStoredLanguage } from "@/shared/i18n/storage";
import {
  DEFAULT_APP_LANGUAGE,
  normalizeLanguageTag,
  type AppLanguage,
} from "@/shared/i18n/types";

const resources = {
  zh: {
    common: commonZh,
    wpfVersions: wpfVersionsZh,
    appDownloads: appDownloadsZh,
    attendance: attendanceZh,
    login: loginZh,
    home: homeZh,
    installmentOrders: installmentOrdersZh,
    localSupplierInvoices: localSupplierInvoicesZh,
    cart: cartZh,
    domesticPurchase: domesticPurchaseZh,
    deviceManagement: deviceManagementZh,
    employeeProfile: employeeProfileZh,
    employeeProfileReview: employeeProfileReviewZh,
    minorEmployment: minorEmploymentZh,
    orders: ordersZh,
    advertisements: advertisementsZh,
    promotions: promotionsZh,
    settings: settingsZh,
    seasonalCards: seasonalCardsZh,
    storeVouchers: storeVouchersZh,
    storeCash: storeCashZh,
    storeInventory: storeInventoryZh,
    storeStocktake: storeStocktakeZh,
    storeStockAdjust: storeStockAdjustZh,
    storeReorder: storeReorderZh,
    posSettings: posSettingsZh,
    chat: chatZh,
    posMessages: posMessagesZh,
    mail: mailZh,
    deviceAgent: deviceAgentZh,
    deviceAgentPolicy: deviceAgentPolicyZh,
    dailyCloses: dailyClosesZh,
    pricingStrategies: pricingStrategiesZh,
    specialProductCategories: specialProductCategoriesZh,
    faceMatch: faceMatchZh,
    trafficStats: trafficStatsZh,
    staffNotices: staffNoticesZh,
    attendanceLeave: attendanceLeaveZh,
    attendanceHours: attendanceHoursZh,
    payslips: payslipsZh,
    notifications: notificationsZh,
    push: pushZh,
    productQuery: productQueryZh,
    productInsights: productInsightsZh,
    priceUpdates: priceUpdatesZh,
    warehouseProductInsights: warehouseProductInsightsZh,
    warehousePicking: warehousePickingZh,
    packing: packingZh,
    seasonalProductInsights: seasonalProductInsightsZh,
    containerNewProducts: containerNewProductsZh,
    containerDetail: containerDetailZh,
    appInstall: appInstallZh,
    salesOrders: salesOrdersZh,
    legacyEmployeeLogs: legacyEmployeeLogsZh,
    preorder: preorderZh,
    supplyNotice: supplyNoticeZh,
    userManagement: userManagementZh,
    peoplePos: peoplePosZh,
    people: peopleZh,
    peopleForm: peopleFormZh,
    peopleDetail: peopleDetailZh,
    peopleProfiles: peopleProfilesZh,
    peopleAccess: peopleAccessZh,
    cashRegisterUsers: cashRegisterUsersZh,
    peopleRoles: peopleRolesZh,
    warehouse: warehouseZh,
    temporaryAccess: temporaryAccessZh,
    workbench: workbenchZh,
    accountSwitch: accountSwitchZh,
    employeeAvatar: employeeAvatarZh,
    networkTest: networkTestZh,
  },
  en: {
    common: commonEn,
    wpfVersions: wpfVersionsEn,
    appDownloads: appDownloadsEn,
    attendance: attendanceEn,
    login: loginEn,
    home: homeEn,
    installmentOrders: installmentOrdersEn,
    localSupplierInvoices: localSupplierInvoicesEn,
    cart: cartEn,
    domesticPurchase: domesticPurchaseEn,
    deviceManagement: deviceManagementEn,
    employeeProfile: employeeProfileEn,
    employeeProfileReview: employeeProfileReviewEn,
    minorEmployment: minorEmploymentEn,
    orders: ordersEn,
    advertisements: advertisementsEn,
    promotions: promotionsEn,
    settings: settingsEn,
    seasonalCards: seasonalCardsEn,
    storeVouchers: storeVouchersEn,
    storeCash: storeCashEn,
    storeInventory: storeInventoryEn,
    storeStocktake: storeStocktakeEn,
    storeStockAdjust: storeStockAdjustEn,
    storeReorder: storeReorderEn,
    posSettings: posSettingsEn,
    chat: chatEn,
    posMessages: posMessagesEn,
    mail: mailEn,
    deviceAgent: deviceAgentEn,
    deviceAgentPolicy: deviceAgentPolicyEn,
    dailyCloses: dailyClosesEn,
    pricingStrategies: pricingStrategiesEn,
    specialProductCategories: specialProductCategoriesEn,
    faceMatch: faceMatchEn,
    trafficStats: trafficStatsEn,
    staffNotices: staffNoticesEn,
    attendanceLeave: attendanceLeaveEn,
    attendanceHours: attendanceHoursEn,
    payslips: payslipsEn,
    notifications: notificationsEn,
    push: pushEn,
    productQuery: productQueryEn,
    productInsights: productInsightsEn,
    priceUpdates: priceUpdatesEn,
    warehouseProductInsights: warehouseProductInsightsEn,
    warehousePicking: warehousePickingEn,
    packing: packingEn,
    seasonalProductInsights: seasonalProductInsightsEn,
    containerNewProducts: containerNewProductsEn,
    containerDetail: containerDetailEn,
    appInstall: appInstallEn,
    salesOrders: salesOrdersEn,
    legacyEmployeeLogs: legacyEmployeeLogsEn,
    preorder: preorderEn,
    supplyNotice: supplyNoticeEn,
    userManagement: userManagementEn,
    peoplePos: peoplePosEn,
    people: peopleEn,
    peopleForm: peopleFormEn,
    peopleDetail: peopleDetailEn,
    peopleProfiles: peopleProfilesEn,
    peopleAccess: peopleAccessEn,
    cashRegisterUsers: cashRegisterUsersEn,
    peopleRoles: peopleRolesEn,
    warehouse: warehouseEn,
    temporaryAccess: temporaryAccessEn,
    workbench: workbenchEn,
    accountSwitch: accountSwitchEn,
    employeeAvatar: employeeAvatarEn,
    networkTest: networkTestEn,
  },
} as const;

let initPromise: Promise<void> | null = null;

function detectDeviceLanguage(): AppLanguage {
  try {
    const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale;
    return normalizeLanguageTag(intlLocale);
  } catch {
    return DEFAULT_APP_LANGUAGE;
  }
}

async function detectInitialLanguage() {
  const storedLanguage = await getStoredLanguage();
  return storedLanguage ?? detectDeviceLanguage() ?? DEFAULT_APP_LANGUAGE;
}

if (!i18n.isInitialized) {
  void i18n.use(initReactI18next).init({
    resources,
    lng: DEFAULT_APP_LANGUAGE,
    fallbackLng: DEFAULT_APP_LANGUAGE,
    defaultNS: "common",
    ns: ["appDownloads", "wpfVersions", "common", "advertisements", "attendance", "login", "home", "cart", "domesticPurchase", "deviceManagement", "employeeProfile", "employeeProfileReview", "minorEmployment", "installmentOrders", "localSupplierInvoices", "orders", "promotions", "preorder", "seasonalCards", "settings", "storeVouchers", "storeCash", "storeInventory", "storeStocktake", "storeStockAdjust", "storeReorder", "dailyCloses", "pricingStrategies", "specialProductCategories", "faceMatch", "notifications", "push", "productQuery", "productInsights", "priceUpdates", "warehouseProductInsights", "warehousePicking", "packing", "posSettings", "chat", "posMessages", "mail", "deviceAgent", "deviceAgentPolicy", "seasonalProductInsights", "containerNewProducts", "containerDetail", "appInstall", "salesOrders", "legacyEmployeeLogs", "userManagement", "people", "cashRegisterUsers", "warehouse", "workbench", "peopleDetail", "peopleProfiles", "peopleForm", "peoplePos", "peopleRoles", "peopleAccess", "accountSwitch", "employeeAvatar", "networkTest", "staffNotices", "temporaryAccess"],
    interpolation: {
      escapeValue: false,
    },
    compatibilityJSON: "v4",
    returnNull: false,
  });
}

export async function initI18n() {
  if (!initPromise) {
    initPromise = (async () => {
      const language = await detectInitialLanguage();
      if (i18n.resolvedLanguage !== language) {
        await i18n.changeLanguage(language);
      }
    })();
  }

  await initPromise;
}

export async function setAppLanguage(language: AppLanguage) {
  await setStoredLanguage(language);
  await i18n.changeLanguage(language);
}

export { getStoredLanguage, i18n };
