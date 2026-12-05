export enum ProductCreationType {
  Normal = 0,
  Set = 1,
  SetSubItem = 2,
}

export interface DomesticSupplierOption {
  supplierCode: string;
  supplierName: string;
}

export interface DomesticProductListItem {
  productCode: string;
  supplierCode: string;
  supplierName: string;
  productName: string | null;
  englishProductName: string | null;
  hbProductNo: string | null;
  barcode: string | null;
  productSpecification: string | null;
  productType: number | null;
  domesticPrice: number | null;
  oemPrice: number | null;
  importPrice: number | null;
  packingQuantity: number | null;
  unitVolume: number | null;
  middlePackQuantity: number | null;
  productImage: string | null;
  isActive: boolean;
}

export interface DomesticProductListQuery {
  page?: number;
  pageSize?: number;
  supplierCode?: string | null;
  productNo?: string | null;
}

export interface DomesticProductListResult {
  items: DomesticProductListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface UpdateDomesticProductRequest {
  productName?: string | null;
  englishProductName?: string | null;
  productSpecification?: string | null;
  productType?: number;
  domesticPrice?: number | null;
  oemPrice?: number | null;
  importPrice?: number | null;
  packingQuantity?: number | null;
  unitVolume?: number | null;
  middlePackQuantity?: number | null;
  productImage?: string | null;
  isActive?: boolean;
}

export interface DomesticProductEditDraft extends Omit<DomesticProductListItem, "isActive"> {
  isActive: boolean;
}

export interface ProductPrefixOption {
  prefixCode: string;
  prefixName: string;
  prefixDescription?: string | null;
}

/**
 * 前缀管理里的一条前缀。prefixCode 是前缀记录的主键（UUID），prefixName 才是写进货号的前缀文本（如 "ABC"）。
 */
export interface ProductPrefixCodeItem {
  prefixCode: string;
  supplierCode: string;
  supplierName?: string | null;
  prefixName: string;
  prefixDescription?: string | null;
  isActive: boolean;
  sortOrder?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

/** 新增 / 编辑前缀的请求体；编辑时不带 supplierCode（后端不允许改供应商）。 */
export interface SavePrefixCodePayload {
  supplierCode?: string;
  prefixName: string;
  prefixDescription?: string;
  isActive: boolean;
  sortOrder?: number;
}

/** 某前缀下的国内商品（前缀管理页里展开查看）。 */
export interface PrefixCodeProductItem {
  productCode: string;
  hbProductNo: string;
  barcode: string;
  productName: string;
  productType: number;
  domesticPrice?: number | null;
  isActive: boolean;
}

export interface PagedItems<T> {
  items: T[];
  total: number;
}

export interface DomesticProductBatch {
  batchNumber: string;
  supplierCode: string;
  supplierName?: string | null;
  prefixCode?: string | null;
  normalCount: number;
  setCount: number;
  totalCount: number;
  createdAt: string;
  createdBy?: string | null;
}

export interface DomesticProductBatchItem {
  productCode: string;
  itemNumber: string;
  hbProductNo: string;
  barcode: string;
  productName: string;
  productType: ProductCreationType;
  privateLabelPrice?: number | null;
  setQuantity?: number | null;
  setPrice?: number | null;
  parentItemNumber?: string | null;
}

export interface DomesticProductBatchDetail extends DomesticProductBatch {
  items: DomesticProductBatchItem[];
}

export interface CreateDomesticProductBatchRequest {
  supplierCode: string;
  prefixCode?: string;
  prefixName?: string;
  items: CreateDomesticProductBatchItem[];
}

export interface CreateDomesticProductBatchItem {
  productName?: string;
  productType: ProductCreationType;
  privateLabelPrice?: number | null;
  setQuantity?: number | null;
  setPrice?: number | null;
  createCount?: number;
  subItems?: CreateDomesticProductBatchItem[];
}

export interface CreateDomesticProductBatchResult {
  batchNumber: string;
  totalCreated: number;
  normalProductCount: number;
  setProductCount: number;
}

export interface DomesticSetTemplateSummary {
  templateId: string;
  supplierCode: string;
  templateName: string;
  setProductName: string;
  isEnabled: boolean;
  setQuantity: number;
  updatedAt?: string;
}

export interface DomesticSetTemplateDetail extends DomesticSetTemplateSummary {
  subItems: {
    productName: string;
    privateLabelPrice: number;
    sortOrder: number;
  }[];
}

export interface SaveDomesticSetTemplateRequest {
  supplierCode: string;
  templateName: string;
  setProductName: string;
  isEnabled?: boolean;
  subItems: {
    productName: string;
    privateLabelPrice: number;
  }[];
}

export interface UpdateDomesticProductBatchItemsRequest {
  items: {
    productCode: string;
    productName?: string | null;
    privateLabelPrice?: number | null;
  }[];
}
