import React, { useState, useEffect, useMemo, useCallback } from "react";
import { StarIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { toast } from "react-hot-toast";
// For the reader's language only — the rest of this page is still hardcoded
// English, which is a separate job from making its category list real.
import { useTranslation } from "react-i18next";
import { useDebouncedSearch } from "../../hooks/useDebouncedSearch";
import { useProductStore } from "../../stores/product.store";
import { useBrandStore } from "../../stores/brand.store";
import { useCategoryStore } from "../../stores/category.store";
import { useVendorStore } from "../../stores/vendor.store";
import type { Product, ProductImage } from "../../types/product.type";
import type { Category } from "../../types/category.type";
import BulkProductUpload from "../../components/vendor/BulkProductUpload";
import { useMoney } from "../../lib/money";

const VendorProductManagement: React.FC<{ openCreation?: boolean }> = ({ openCreation = false }) => {
  const money = useMoney();
  const { i18n } = useTranslation();
  const {
    products,
    paginated,
    loading,
    /*
      The dashboard listing, not the storefront's.

      `fetchProducts` reads `/products`, which is the public route: no session
      is attached to it, so the handler applies the visitor's filter —
      isActive, not deleted, approvalStatus "approved". A vendor's own screen
      was therefore showing them only their published products. Everything
      they had just submitted was missing from it, which is the state a vendor
      most wants to look at, and the "Pending" tab beside the search box could
      never match anything at all: a product with requests waiting on it is
      inactive and unapproved by definition, so the filter had already removed
      every row that tab exists to show.

      `/products/manage` is the same listing behind a session, which is what
      lets the handler answer with the account's own products whatever state
      they are in. It is gated on products.view, which the Store role holds.
    */
    fetchManagedProducts: fetchProducts,
    createProduct,
    updateProduct,
    deleteProduct,
  } = useProductStore();

  const { brands, fetchBrands } = useBrandStore();
  const { categories: allCategories, fetchCategories } = useCategoryStore();
  const { vendorStore, fetchVendorStore } = useVendorStore();

  const [showCreateModal, setShowCreateModal] = useState(openCreation);
  const [showBulkUpload, setShowBulkUpload] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const search = useDebouncedSearch(searchTerm);
  const [page, setPage] = useState(1);
  const [categoryFilter, setCategoryFilter] = useState("");
  const [activeTab, setActiveTab] = useState<"all" | "pending">("all");

  const [productForm, setProductForm] = useState({
    name: "",
    description: "",
    price: 0,
    salePrice: 0,
    stock: 0,
    category: "",
    brand: "",
    images: [] as ProductImage[],
    features: [] as string[],
    attributes: [] as Array<{ name: string; value: string }>,
    tags: [] as string[],
  });

  useEffect(() => {
    fetchVendorStore();
    fetchBrands();
    fetchCategories();
  }, [fetchVendorStore, fetchBrands, fetchCategories]);

  const refreshProducts = useCallback(() => {
    if (!vendorStore?._id) return;
    return fetchProducts({
      storeId: vendorStore._id, page, limit: 25, search: search || undefined,
      categoryId: categoryFilter || undefined,
      hasPendingRequests: activeTab === "pending" ? true : undefined,
    });
  }, [fetchProducts, vendorStore?._id, page, search, categoryFilter, activeTab]);

  useEffect(() => { void refreshProducts(); }, [refreshProducts]);

  const resetForm = () => {
    setProductForm({
      name: "",
      description: "",
      price: 0,
      salePrice: 0,
      stock: 0,
      category: "",
      brand: "",
      images: [],
      features: [],
      attributes: [],
      tags: [],
    });
    setEditingProduct(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    try {
      if (editingProduct) {
        await updateProduct(editingProduct._id, productForm);
        toast.success("Product updated successfully!");
      } else {
        await createProduct(productForm);
        toast.success("Product created successfully!");
      }

      setShowCreateModal(false);
      resetForm();
      if (vendorStore?._id) {
        void refreshProducts();
      }
    } catch {
      toast.error("Failed to save product");
    }
  };

  const handleEdit = (product: Product) => {
    setEditingProduct(product);
    setProductForm({
      name: product.name,
      description: product.description || "",
      price: product.price,
      salePrice: product.salePrice || 0,
      stock: product.stock,
      category:
        typeof product.category === "string"
          ? product.category
          : product.category?._id || "",
      brand:
        typeof product.brand === "string"
          ? product.brand
          : product.brand?._id || "",
      images: product.images,
      features: product.features || [],
      attributes: product.attributes || [],
      tags: product.tags || [],
    });
    setShowCreateModal(true);
  };

  const handleDelete = async (productId: string) => {
    if (window.confirm("Are you sure you want to delete this product?")) {
      try {
        await deleteProduct(productId);
        toast.success("Product deleted successfully!");
        if (vendorStore?._id) {
          void refreshProducts();
        }
      } catch {
        toast.error("Failed to delete product");
      }
    }
  };

  const filteredProducts = products;
  const totalPages = paginated?.pages ?? 1;

  const pendingCount = products.filter(
    (p) => (p as any).hasPendingRequests === true
  ).length;

  /*
    The shop's actual categories, indented as the tree reads.

    What stood here was a literal array of six English words — Electronics,
    Fashion, Home & Garden, Sports, Books, Toys — that name nothing in this
    catalogue. Everything downstream of it was broken as a result, in three
    separate ways at once:

      • `category` on a product is an ObjectId. The form put the *word* in it,
        so every save from this screen sent `category: "Fashion"`, which is
        not an id and cannot be cast to one. A vendor could not create a
        product here at all.
      • Editing loaded the product's real category id into the select, and no
        <option> had that value, so the field rendered blank — while being
        marked required. The only way to submit was to pick one of the six
        fictional categories, which then failed as above.
      • The filter compared `product.category`, an id or a populated object,
        against the chosen word. Never equal, so picking any category emptied
        the grid.

    The options carry ids now, and the label is the category's own name in the
    reader's language, prefixed by its depth so a third-level entry is
    distinguishable from the similarly named one two branches over.
  */
  const categoryOptions = useMemo(() => {
    const parentIdOf = (c: Category): string | null => {
      const parent = c.parentCategory;
      if (!parent) return null;
      return typeof parent === "string" ? parent : parent._id || null;
    };
    const label = (c: Category) =>
      (i18n.language === "ar" && c.nameAr ? c.nameAr : c.name) || "";

    const childrenOf = new Map<string | null, Category[]>();
    for (const c of allCategories || []) {
      if (!c || c.deleted) continue;
      const key = parentIdOf(c);
      childrenOf.set(key, [...(childrenOf.get(key) || []), c]);
    }
    for (const list of childrenOf.values()) {
      list.sort(
        (a, b) =>
          (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
          label(a).localeCompare(label(b))
      );
    }

    const options: Array<{ id: string; label: string }> = [];
    const walk = (parentId: string | null, depth: number) => {
      for (const c of childrenOf.get(parentId) || []) {
        options.push({ id: c._id, label: `${"— ".repeat(depth)}${label(c)}` });
        walk(c._id, depth + 1);
      }
    };
    walk(null, 0);
    return options;
  }, [allCategories, i18n.language]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-gray-900">
            Product Management
          </h1>
          <p className="text-sm sm:text-base text-gray-600">Manage your store products</p>
        </div>
        <div className="flex flex-wrap gap-2 sm:gap-3">
          <button
            onClick={() => setShowBulkUpload(!showBulkUpload)}
            className="bg-blue-500 text-white px-3 sm:px-4 py-2 text-sm sm:text-base rounded-md hover:bg-blue-600 flex items-center gap-2"
          >
 Bulk Upload
          </button>
          <button
            onClick={() => {
              resetForm();
              setShowCreateModal(true);
            }}
            className="bg-yellow-500 text-white px-3 sm:px-4 py-2 text-sm sm:text-base rounded-md hover:bg-yellow-600"
          >
            Add New Product
          </button>
        </div>
      </div>

      {/* Bulk Upload Section */}
      {showBulkUpload && (
        <BulkProductUpload onUploadComplete={() => {
          if (vendorStore?._id) {
            void refreshProducts();
          }
        }} />
      )}

      {/* Tabs */}
      <div className="bg-white rounded-lg shadow-sm overflow-hidden">
        <div className="border-b">
          <div className="flex overflow-x-auto">
            <button
              onClick={() => { setActiveTab("all"); setPage(1); }}
              className={`px-4 sm:px-6 py-3 font-medium text-sm transition-colors flex-shrink-0 whitespace-nowrap ${
                activeTab === "all"
                  ? "border-b-2 border-yellow-500 text-gray-900 bg-yellow-50"
                  : "text-gray-600 hover:text-gray-900"
              }`}
            >
              All Products ({products.length})
            </button>
            <button
              onClick={() => { setActiveTab("pending"); setPage(1); }}
              className={`px-4 sm:px-6 py-3 font-medium text-sm transition-colors flex-shrink-0 whitespace-nowrap ${
                activeTab === "pending"
                  ? "border-b-2 border-yellow-500 text-gray-900 bg-yellow-50"
                  : "text-gray-600 hover:text-gray-900"
              }`}
            >
              Pending Approval ({pendingCount})
            </button>
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white p-3 sm:p-6 rounded-lg shadow-sm">
        <div className="flex flex-col sm:flex-row gap-3 sm:gap-4">
          <div className="flex-1">
            <input
              type="text"
              placeholder="Search products..."
              value={searchTerm}
              onChange={(e) => { setSearchTerm(e.target.value); setPage(1); }}
              className="w-full px-4 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-yellow-500"
            />
          </div>
          <div>
            <select
              value={categoryFilter}
              onChange={(e) => { setCategoryFilter(e.target.value); setPage(1); }}
              className="px-4 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-yellow-500"
            >
              <option value="">All Categories</option>
              {categoryOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Products Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
        {filteredProducts.map((product) => (
          <div
            key={product._id}
            className={`bg-white rounded-lg shadow-sm overflow-hidden ${
              (product as any).hasPendingRequests
                ? "border-2 border-yellow-400"
                : ""
            }`}
          >
            {(product as any).hasPendingRequests && (
              <div className="bg-yellow-100 border-b border-yellow-200 px-4 py-2 flex items-center gap-2">
                <span className="text-yellow-700 text-sm font-medium">
                  Pending Admin Approval
                </span>
              </div>
            )}
            <div className="aspect-w-16 aspect-h-9">
              <img
                // /placeholder-product.jpg is not a file in public/ and never
                // was — the only other name for this in the codebase. It fell
                // through to the SPA's index.html, so a vendor's product with
                // no picture showed a broken image in their own table.
                src={product.images[0]?.url || "/placeholder.png"}
                alt={product.name}
                className="w-full h-48 object-cover"
               loading="lazy" decoding="async"/>
            </div>
            <div className="p-4">
              <h3 className="font-semibold text-gray-900 mb-2">
                {product.name}
              </h3>
              <p className="text-gray-600 text-sm mb-3 line-clamp-2">
                {product.description}
              </p>

              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  {product.salePrice && product.salePrice < product.price ? (
                    <>
                      <span className="text-lg font-bold text-gray-900">
                        {money(product.salePrice)}
                      </span>
                      <span className="text-sm text-gray-500 line-through">
                        {money(product.price)}
                      </span>
                    </>
                  ) : (
                    <span className="text-lg font-bold text-gray-900">
                      {money(product.price)}
                    </span>
                  )}
                </div>
                <span
                  className={`px-2 py-1 text-xs font-medium rounded-full ${
                    product.stock > 0
                      ? "bg-green-100 text-green-800"
                      : "bg-red-100 text-red-800"
                  }`}
                >
                  {product.stock > 0
                    ? `${product.stock} in stock`
                    : "Out of stock"}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-1">
                  <StarIcon className="w-4 h-4 text-yellow-400" aria-hidden="true" />
                  <span className="text-sm text-gray-600">
                    {product.rating?.toFixed(1) || "0.0"}
                  </span>
                </div>
                <div className="flex items-center space-x-2">
                  <button
                    onClick={() => handleEdit(product)}
                    className="text-blue-600 hover:text-blue-500 text-sm"
                  >
                    Edit
                  </button>
                  <button
                    onClick={() => handleDelete(product._id)}
                    className="text-red-600 hover:text-red-500 text-sm"
                  >
                    Delete
                  </button>
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>

      {filteredProducts.length === 0 && (
        <div className="text-center py-12">
          <div className="text-gray-500 text-lg">No products found</div>
          <p className="text-gray-400 mt-2">
            {searchTerm || categoryFilter
              ? "Try adjusting your search or filter criteria."
              : "Start by adding your first product."}
          </p>
        </div>
      )}

      {/* Create/Edit Product Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-3 sm:p-4">
          <div className="bg-white rounded-lg w-full max-w-2xl max-h-[90vh] overflow-y-auto mx-2">
            <div className="p-4 sm:p-6">
              <div className="flex justify-between items-center mb-4 sm:mb-6">
                <h3 className="text-lg sm:text-xl font-bold text-gray-900">
                  {editingProduct ? "Edit Product" : "Add New Product"}
                </h3>
                <button
                  onClick={() => {
                    setShowCreateModal(false);
                    resetForm();
                  }}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <XMarkIcon className="w-6 h-6" aria-hidden="true" />
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Product Name *
                    </label>
                    <input
                      type="text"
                      value={productForm.name}
                      onChange={(e) =>
                        setProductForm((prev) => ({
                          ...prev,
                          name: e.target.value,
                        }))
                      }
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-yellow-500"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Category *
                    </label>
                    <select
                      value={productForm.category}
                      onChange={(e) =>
                        setProductForm((prev) => ({
                          ...prev,
                          category: e.target.value,
                        }))
                      }
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-yellow-500"
                      required
                    >
                      <option value="">Select Category</option>
                      {categoryOptions.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Brand
                    </label>
                    <select
                      value={productForm.brand}
                      onChange={(e) =>
                        setProductForm((prev) => ({
                          ...prev,
                          brand: e.target.value,
                        }))
                      }
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-yellow-500"
                    >
                      <option value="">Select Brand</option>
                      {brands?.map((brand) => (
                        <option key={brand._id} value={brand._id}>
                          {brand.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Stock Quantity *
                    </label>
                    <input
                      type="number"
                      value={productForm.stock}
                      onChange={(e) =>
                        setProductForm((prev) => ({
                          ...prev,
                          stock: parseInt(e.target.value),
                        }))
                      }
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-yellow-500"
                      required
                      min="0"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Price *
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={productForm.price}
                      onChange={(e) =>
                        setProductForm((prev) => ({
                          ...prev,
                          price: parseFloat(e.target.value),
                        }))
                      }
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-yellow-500"
                      required
                      min="0"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Sale Price
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={productForm.salePrice}
                      onChange={(e) =>
                        setProductForm((prev) => ({
                          ...prev,
                          salePrice: parseFloat(e.target.value),
                        }))
                      }
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-yellow-500"
                      min="0"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Description *
                  </label>
                  <textarea
                    value={productForm.description}
                    onChange={(e) =>
                      setProductForm((prev) => ({
                        ...prev,
                        description: e.target.value,
                      }))
                    }
                    rows={4}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-yellow-500"
                    required
                  />
                </div>

                <div className="flex justify-end space-x-3">
                  <button
                    type="button"
                    onClick={() => {
                      setShowCreateModal(false);
                      resetForm();
                    }}
                    className="px-4 py-2 text-gray-700 bg-gray-200 rounded-md hover:bg-gray-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={loading}
                    className="px-4 py-2 bg-yellow-500 text-white rounded-md hover:bg-yellow-600 disabled:opacity-50"
                  >
                    {loading
                      ? "Saving..."
                      : editingProduct
                      ? "Update Product"
                      : "Create Product"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
      {totalPages > 1 && (
        <nav aria-label="Products pagination" className="flex items-center justify-center gap-4">
          <button type="button" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>Previous page</button>
          <span>{page} / {totalPages}</span>
          <button type="button" disabled={page >= totalPages || loading} onClick={() => setPage(page + 1)}>Next page</button>
        </nav>
      )}
    </div>
  );
};

export default VendorProductManagement;
