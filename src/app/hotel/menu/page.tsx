"use client";

import { useEffect, useState, useMemo } from "react";
import Image from "next/image";
import { useAuth } from "@/lib/contexts";
import { useMerchant } from "@/lib/contexts/MerchantContext";
import { showToast } from "@/lib/components/common/Toast";
import { Modal } from "@/lib/components/common/Modal";
import { SafeFoodImage } from "@/lib/components/common/SafeFoodImage";
import { validateMenuImageUrl, validateMenuMeasureUnit } from "@/lib/hotel/menuValidation";
import { MEASURE_UNIT_MAX_LENGTH } from "@/lib/storefront/culinaryMetadata";
import { Loader2, MenuSquare, Plus, Edit2, Trash2, Tag, ArrowRight, IndianRupee, Gift, Search, X } from "lucide-react";
import { DATE_BOX_PRESETS } from "@/lib/together/togetherHelpers";

const STUDIO_DISH_PRESETS: ReadonlyArray<{ label: string; file: string }> = [
  { label: "Butter Chicken", file: "butter-chicken.png" },
  { label: "Dal Makhani", file: "dal-makhani.png" },
  { label: "Paneer Tikka", file: "paneer-tikka.png" },
  { label: "Chicken Biryani", file: "chicken-biryani.png" },
  { label: "Veg Biryani", file: "veg-biryani.png" },
  { label: "Rasmalai", file: "rasmalai.png" },
  { label: "Shahi Paneer", file: "shahi-paneer.png" },
  { label: "Butter Naan", file: "butter-naan.png" },
  { label: "Punjabi Samosa", file: "punjabi-samosa.png" },
  { label: "Mango Lassi", file: "mango-lassi.png" },
];

function resolveStudioPresetHttpsUrl(file: string): string {
  if (typeof window !== "undefined" && window.location.origin.startsWith("https://")) {
    return `${window.location.origin}/studio/dishes/${file}`;
  }
  return `https://raw.githubusercontent.com/lumirecurtains/Gangaram-dairy/feat/video-clean-ui/public/studio/dishes/${file}`;
}

interface MenuItem {
  id: string;
  name: string;
  description: string;
  ourPrice: number;
  baseCost: number;
  hotelProfit: number;
  isAvailable: boolean;
  aggregatorPrice: number | null;
  category: string;
  imageUrl: string;
  veg: boolean;
  sortOrder: number;
  measureUnit?: string | null;
}

export default function MenuEditorPage() {
  const { user } = useAuth();
  const { merchantId } = useMerchant();
  const [items, setItems] = useState<MenuItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<
    | { kind: "item"; item: MenuItem }
    | { kind: "category"; categoryName: string; count: number }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);

  const [isItemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<Partial<MenuItem> | null>(null);

  const [isCategoryModalOpen, setCategoryModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<{ oldName: string; newName: string } | null>(null);

  const categories = useMemo(() => {
    const cats = [...new Set(items.map((i) => i.category))];
    return cats.sort();
  }, [items]);

  useEffect(() => {
    if (!activeCategory && categories.length > 0) {
      setActiveCategory(categories[0]);
    } else if (categories.length === 0) {
      setActiveCategory(null);
    }
  }, [categories, activeCategory]);

  const loadMenu = async () => {
    if (!user || !merchantId) return;
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/v1/hotel/menu?merchantId=${merchantId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      
      setItems(data.items || []);
    } catch (err: any) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMenu();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, merchantId]);

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem?.name?.trim() || !editingItem?.category?.trim()) {
      return showToast("Name and Category required", "error");
    }

    const baseCost = Number(editingItem.baseCost);
    const ourPrice = Number(editingItem.ourPrice);
    if (!Number.isFinite(ourPrice) || ourPrice < 0) {
      return showToast("Selling Price must be a valid number >= 0", "error");
    }
    if (!Number.isFinite(baseCost) || baseCost < 0) {
      return showToast("Base Cost must be a valid number >= 0", "error");
    }

    const imageCheck = validateMenuImageUrl(editingItem.imageUrl ?? "");
    if (!imageCheck.ok) {
      return showToast(imageCheck.error, "error");
    }

    const measureCheck = validateMenuMeasureUnit(editingItem.measureUnit ?? null);
    if (!measureCheck.ok) {
      return showToast(measureCheck.error, "error");
    }

    const aggregatorPrice =
      editingItem.aggregatorPrice !== undefined &&
      editingItem.aggregatorPrice !== null &&
      String(editingItem.aggregatorPrice) !== ""
        ? Number(editingItem.aggregatorPrice)
        : null;
    if (aggregatorPrice !== null && (!Number.isFinite(aggregatorPrice) || aggregatorPrice < 0)) {
      return showToast("Aggregator Price must be a valid number >= 0", "error");
    }

    setSaving(true);
    try {
      const token = await user?.getIdToken();

      const payload = {
        name: editingItem.name.trim(),
        category: editingItem.category.trim(),
        ourPrice,
        baseCost,
        aggregatorPrice,
        sortOrder: Number.isFinite(Number(editingItem.sortOrder))
          ? Number(editingItem.sortOrder)
          : 0,
        isAvailable: editingItem.isAvailable ?? true,
        veg: editingItem.veg ?? true,
        description: editingItem.description || "",
        imageUrl: imageCheck.data,
        measureUnit: measureCheck.data,
      };

      const res = await fetch("/api/v1/hotel/menu", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          action: editingItem.id ? "update_item" : "create_item",
          merchantId,
          itemId: editingItem.id,
          item: payload
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      showToast(`Item ${editingItem.id ? "updated" : "created"} successfully`, "success");
      setItemModalOpen(false);
      loadMenu();
    } catch (err: any) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const executeConfirmDelete = async () => {
    if (!confirmDelete || deleting) return;
    setDeleting(true);
    try {
      const token = await user?.getIdToken();
      if (confirmDelete.kind === "item") {
        const res = await fetch("/api/v1/hotel/menu", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            action: "delete_item",
            merchantId,
            itemId: confirmDelete.item.id,
          }),
        });
        if (!res.ok) throw new Error((await res.json()).error);
        showToast("Item deleted", "success");
      } else {
        const res = await fetch("/api/v1/hotel/menu", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            action: "delete_category",
            merchantId,
            categoryName: confirmDelete.categoryName,
          }),
        });
        if (!res.ok) throw new Error((await res.json()).error);
        showToast("Category and items deleted", "success");
        if (activeCategory === confirmDelete.categoryName) {
          setActiveCategory(null);
        }
      }
      setConfirmDelete(null);
      loadMenu();
    } catch (err: any) {
      showToast(err.message || "Delete failed", "error");
    } finally {
      setDeleting(false);
    }
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCategory?.newName.trim()) return;
    setSaving(true);
    try {
      const token = await user?.getIdToken();
      const res = await fetch("/api/v1/hotel/menu", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action: "rename_category",
          merchantId,
          oldName: editingCategory.oldName,
          newName: editingCategory.newName.trim()
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      
      showToast("Category renamed", "success");
      setActiveCategory(editingCategory.newName.trim());
      setCategoryModalOpen(false);
      loadMenu();
    } catch (err: any) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const requestDeleteCategory = (catName: string) => {
    const count = items.filter((i) => i.category === catName).length;
    setConfirmDelete({ kind: "category", categoryName: catName, count });
  };

  const toggleAvailability = async (itemId: string, current: boolean) => {
    try {
      const token = await user?.getIdToken();
      await fetch("/api/v1/hotel/menu", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "update_item", merchantId, itemId, item: { isAvailable: !current } }),
      });
      loadMenu();
    } catch (err: any) {
      showToast("Failed to toggle availability", "error");
    }
  };

  const handleBulkToggleCategoryAvailability = async (categoryName: string, targetState: boolean) => {
    const categoryItems = items.filter((i) => i.category === categoryName);
    if (categoryItems.length === 0) return;

    setSaving(true);
    try {
      const token = await user?.getIdToken();
      for (const item of categoryItems) {
        if (item.isAvailable !== targetState) {
          await fetch("/api/v1/hotel/menu", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              action: "update_item",
              merchantId,
              itemId: item.id,
              item: { isAvailable: targetState },
            }),
          });
        }
      }
      showToast(
        `All items in "${categoryName}" marked as ${targetState ? "In Stock" : "Out of Stock"}`,
        "success"
      );
      loadMenu();
    } catch (err: any) {
      showToast("Failed to bulk update availability", "error");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} />
      </div>
    );
  }

  const trimmedSearch = searchQuery.trim().toLowerCase();
  const activeItems = (
    trimmedSearch
      ? items.filter(
          (i) =>
            i.name.toLowerCase().includes(trimmedSearch) ||
            (i.description || "").toLowerCase().includes(trimmedSearch) ||
            i.category.toLowerCase().includes(trimmedSearch)
        )
      : items.filter((i) => i.category === activeCategory)
  ).sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0));

  return (
    <div className="p-4 md:p-6 max-w-6xl mx-auto w-full pb-24">
      <div className="mb-6 flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <MenuSquare className="w-6 h-6" style={{ color: "var(--primary)" }} />
            Menu Editor
          </h1>
          <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>
            Manage categories, items, pricing, and availability.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {DATE_BOX_PRESETS.map((preset) => (
            <button
              key={preset.price}
              type="button"
              onClick={() => {
                setEditingItem({
                  name: preset.name,
                  category: preset.category,
                  description: preset.description,
                  ourPrice: preset.ourPrice,
                  baseCost: preset.baseCost,
                  isAvailable: true,
                  veg: preset.veg,
                });
                setItemModalOpen(true);
              }}
              className="flex items-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-bold border transition-all hover:opacity-90"
              style={{ background: "var(--surface)", borderColor: "var(--border)", color: "var(--text)" }}
              title={`Create a real ₹${preset.price} Date Box combo menu item`}
            >
              <Gift className="w-4 h-4 text-pink-500" /> + ₹{preset.price} Date Box
            </button>
          ))}
          <button
            onClick={() => {
              setEditingItem({ category: activeCategory || "", isAvailable: true, veg: true });
              setItemModalOpen(true);
            }}
            className="flex items-center gap-2 px-6 py-3 rounded-xl text-white font-bold transition-all hover:scale-105 active:scale-95 shadow-lg"
            style={{ background: "var(--primary-fill)" }}
          >
            <Plus className="w-5 h-5" /> Add New Item
          </button>
        </div>
      </div>

      <div className="flex flex-col lg:flex-row gap-6">
        {/* Category Sidebar */}
        <div className="w-full lg:w-64 flex-shrink-0 space-y-2">
          <h3 className="font-bold mb-3 flex items-center justify-between">
            <span>Categories</span>
          </h3>
          
          {categories.length === 0 ? (
            <p className="text-sm italic" style={{ color: "var(--text-secondary)" }}>No categories yet. Add an item to create one.</p>
          ) : (
            <div className="flex overflow-x-auto lg:flex-col gap-2 pb-2 lg:pb-0 scrollbar-none">
              {categories.map(cat => (
                <div key={cat} className="flex group relative">
                  <button
                    onClick={() => setActiveCategory(cat)}
                    className={`flex-1 flex items-center justify-between px-4 py-3 rounded-lg text-sm font-semibold transition-all whitespace-nowrap lg:whitespace-normal border ${
                      activeCategory === cat ? "border-[var(--primary)] text-[var(--primary)]" : "border-transparent text-[var(--text)] hover:bg-[var(--bg)]"
                    }`}
                    style={{ background: activeCategory === cat ? "var(--primary-light)" : "var(--surface)" }}
                  >
                    {cat}
                    {activeCategory === cat && <ArrowRight className="w-4 h-4 hidden lg:block" />}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Items List */}
        <div className="flex-1">
          {/* Item Search Bar (UX-001) */}
          <div className="mb-4 relative">
            <Search
              className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: "var(--text-secondary)" }}
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search menu items by name, description, or category..."
              aria-label="Search menu items"
              className="w-full min-h-[44px] pl-10 pr-10 py-2.5 rounded-xl border text-sm outline-none focus:border-[var(--primary)]"
              style={{
                background: "var(--surface)",
                borderColor: "var(--border)",
                color: "var(--text)",
              }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear menu search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex items-center justify-center min-w-[36px] min-h-[36px] rounded-lg hover:opacity-80"
                style={{ color: "var(--text-secondary)" }}
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>

          {!trimmedSearch && activeCategory && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 bg-[var(--surface)] p-4 rounded-xl border border-[var(--border)]">
              <h2 className="text-xl font-bold flex items-center gap-2">
                <Tag className="w-5 h-5 text-[var(--accent)]" /> {activeCategory}
              </h2>
              
              {/* Category Bulk Stock Toggle Controls (Module C3 Refinement) */}
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => handleBulkToggleCategoryAvailability(activeCategory, true)}
                  disabled={saving}
                  className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/20 transition-all disabled:opacity-50"
                  title="Enable stock for all items in this category"
                >
                  Enable All
                </button>

                <button
                  type="button"
                  onClick={() => handleBulkToggleCategoryAvailability(activeCategory, false)}
                  disabled={saving}
                  className="px-3 py-1.5 rounded-lg text-xs font-bold bg-rose-500/10 text-rose-400 border border-rose-500/30 hover:bg-rose-500/20 transition-all disabled:opacity-50"
                  title="Disable stock for all items in this category"
                >
                  Disable All
                </button>

                <div className="h-4 w-px bg-border mx-1" />

                <button
                  type="button"
                  onClick={() => { setEditingCategory({ oldName: activeCategory, newName: activeCategory }); setCategoryModalOpen(true); }}
                  aria-label={`Rename category ${activeCategory}`}
                  title={`Rename category ${activeCategory}`}
                  className="inline-flex items-center justify-center min-w-[40px] min-h-[40px] rounded-lg hover:bg-gray-100 text-gray-600 transition-colors"
                >
                  <Edit2 className="w-4 h-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => requestDeleteCategory(activeCategory)}
                  aria-label={`Delete category ${activeCategory}`}
                  title={`Delete category ${activeCategory}`}
                  className="inline-flex items-center justify-center min-w-[40px] min-h-[40px] rounded-lg hover:bg-red-50 text-red-600 transition-colors"
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          {trimmedSearch && (
            <p className="text-xs font-semibold mb-3 px-1" style={{ color: "var(--text-secondary)" }}>
              Showing {activeItems.length} matching {activeItems.length === 1 ? "item" : "items"} across all categories
            </p>
          )}

          {activeItems.length === 0 ? (
            <div className="text-center py-16 bg-[var(--surface)] rounded-xl border border-[var(--border)]">
              <MenuSquare className="w-12 h-12 mx-auto mb-3 opacity-30" style={{ color: "var(--text-secondary)" }} />
              <p className="font-medium text-lg">
                {trimmedSearch ? `No items matching "${searchQuery.trim()}"` : "No items in this category"}
              </p>
              <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>
                {trimmedSearch ? "Try another search term or clear the search box." : 'Click "Add New Item" to create one.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {activeItems.map(item => (
                <div key={item.id} className="flex gap-4 p-4 rounded-xl border transition-all" style={{ background: "var(--surface)", borderColor: "var(--border)", opacity: item.isAvailable ? 1 : 0.6 }}>
                  <div className="w-20 h-20 rounded-lg flex-shrink-0 bg-[var(--bg)] border border-[var(--border)] flex items-center justify-center overflow-hidden relative">
                    <SafeFoodImage
                      src={item.imageUrl}
                      alt={item.name}
                      sizes="80px"
                      fallbackVariant={item.veg ? "veg" : "non_veg"}
                      className="object-cover"
                    />
                    {!item.isAvailable && (
                      <div className="absolute inset-0 bg-black/50 flex items-center justify-center text-white text-[10px] font-bold">
                        OUT
                      </div>
                    )}
                  </div>
                  
                  <div className="flex-1 min-w-0">
                    <div className="flex justify-between items-start mb-1">
                      <div className="flex items-center gap-2">
                        <span className="w-3 h-3 rounded-sm border flex items-center justify-center" style={{ borderColor: item.veg ? "var(--accent)" : "var(--error)" }}>
                          <span className="w-1.5 h-1.5 rounded-sm" style={{ background: item.veg ? "var(--accent)" : "var(--error)" }} />
                        </span>
                        <h4 className="font-bold truncate">{item.name}</h4>
                      </div>
                      <span className="font-bold flex items-center"><IndianRupee className="w-3 h-3"/>{item.ourPrice}</span>
                    </div>
                    
                    <p className="text-xs line-clamp-1 mb-2" style={{ color: "var(--text-secondary)" }}>{item.description}</p>
                    
                    <div className="flex items-center justify-between mt-auto">
                      <button
                        onClick={() => toggleAvailability(item.id, item.isAvailable)}
                        className={`text-xs font-bold px-3 py-1 rounded-full border transition-all ${item.isAvailable ? 'bg-green-50 text-green-700 border-green-200 hover:bg-red-50 hover:text-red-700' : 'bg-red-50 text-red-700 border-red-200 hover:bg-green-50 hover:text-green-700'}`}
                      >
                        {item.isAvailable ? "In Stock (Click to Disable)" : "Out of Stock (Click to Enable)"}
                      </button>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => { setEditingItem(item); setItemModalOpen(true); }}
                          aria-label={`Edit ${item.name}`}
                          title={`Edit ${item.name}`}
                          className="inline-flex items-center justify-center min-w-[40px] min-h-[40px] text-gray-500 hover:bg-gray-100 rounded-lg"
                        >
                          <Edit2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDelete({ kind: "item", item })}
                          aria-label={`Delete ${item.name}`}
                          title={`Delete ${item.name}`}
                          className="inline-flex items-center justify-center min-w-[40px] min-h-[40px] text-red-500 hover:bg-red-50 rounded-lg"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Item Modal */}
      {isItemModalOpen && editingItem && (
        <Modal isOpen={true} onClose={() => setItemModalOpen(false)} title={editingItem.id ? "Edit Item" : "Create Item"}>
          <form onSubmit={handleSaveItem} className="space-y-4">
            <div className="flex items-center gap-4 mb-2">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="radio" checked={editingItem.veg} onChange={() => setEditingItem(p => ({...p, veg: true}))} />
                <span className="text-sm font-semibold text-green-700">Veg</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="radio" checked={!editingItem.veg} onChange={() => setEditingItem(p => ({...p, veg: false}))} />
                <span className="text-sm font-semibold text-red-700">Non-Veg</span>
              </label>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Name *</label>
              <input type="text" required value={editingItem.name || ""} onChange={e => setEditingItem(p => ({...p, name: e.target.value}))} className="w-full p-2.5 rounded-lg border text-sm" style={{ background: "var(--bg)", borderColor: "var(--border)" }} />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Category *</label>
              <input type="text" required value={editingItem.category || ""} onChange={e => setEditingItem(p => ({...p, category: e.target.value}))} list="category-list" className="w-full p-2.5 rounded-lg border text-sm" style={{ background: "var(--bg)", borderColor: "var(--border)" }} />
              <datalist id="category-list">
                {categories.map(c => <option key={c} value={c} />)}
              </datalist>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Description</label>
              <textarea rows={2} value={editingItem.description || ""} onChange={e => setEditingItem(p => ({...p, description: e.target.value}))} className="w-full p-2.5 rounded-lg border text-sm resize-none" style={{ background: "var(--bg)", borderColor: "var(--border)" }} />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold mb-1">Selling Price *</label>
                <input type="number" min="0" required value={editingItem.ourPrice ?? ""} onChange={e => setEditingItem(p => ({...p, ourPrice: e.target.value === "" ? undefined : Number(e.target.value)}))} className="w-full p-2.5 rounded-lg border text-sm" style={{ background: "var(--bg)", borderColor: "var(--border)" }} />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Base Cost *</label>
                <input type="number" min="0" required value={editingItem.baseCost ?? ""} onChange={e => setEditingItem(p => ({...p, baseCost: e.target.value === "" ? undefined : Number(e.target.value)}))} className="w-full p-2.5 rounded-lg border text-sm" style={{ background: "var(--bg)", borderColor: "var(--border)" }} />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Aggregator Price (Optional)</label>
                <input type="number" min="0" value={editingItem.aggregatorPrice ?? ""} onChange={e => setEditingItem(p => ({...p, aggregatorPrice: e.target.value ? Number(e.target.value) : null}))} className="w-full p-2.5 rounded-lg border text-sm" style={{ background: "var(--bg)", borderColor: "var(--border)" }} />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Sort Order</label>
                <input type="number" value={editingItem.sortOrder ?? 0} onChange={e => setEditingItem(p => ({...p, sortOrder: Number(e.target.value)}))} className="w-full p-2.5 rounded-lg border text-sm" style={{ background: "var(--bg)", borderColor: "var(--border)" }} />
              </div>
            </div>

            <div>
              <label htmlFor="menu-measure-unit" className="block text-xs font-semibold mb-1">Selling Unit / Pack Size (Optional)</label>
              <input
                id="menu-measure-unit"
                type="text"
                maxLength={MEASURE_UNIT_MAX_LENGTH}
                value={editingItem.measureUnit || ""}
                onChange={e => setEditingItem(p => ({...p, measureUnit: e.target.value}))}
                placeholder="e.g. 250g, 500ml, 1L, 2 pcs, 1 plate"
                aria-describedby="menu-measure-unit-hint"
                className="w-full p-2.5 rounded-lg border text-sm"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
              />
              <p id="menu-measure-unit-hint" className="text-[11px] mt-1" style={{ color: "var(--text-secondary)" }}>
                Leave blank for standard 1 item pricing, or specify one unit (g, kg, ml, L, pcs, plate, bowl, box).
              </p>
            </div>

            <div>
              <label htmlFor="menu-image-url" className="block text-xs font-semibold mb-1">Image URL (HTTPS only)</label>
              <input
                id="menu-image-url"
                type="url"
                value={editingItem.imageUrl || ""}
                onChange={e => setEditingItem(p => ({...p, imageUrl: e.target.value}))}
                className="w-full p-2.5 rounded-lg border text-sm"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                placeholder="https://images.unsplash.com/..."
                aria-describedby="menu-image-url-hint"
              />
              <p id="menu-image-url-hint" className="text-[11px] mt-1" style={{ color: "var(--text-secondary)" }}>
                Optional. Pick a free Studio Cutout below or paste any public https:// image URL.
              </p>

              {/* Free Zero-Storage Studio Cutout Library */}
              <div className="mt-2.5">
                <p className="text-[11px] font-semibold mb-1.5" style={{ color: "var(--text-secondary)" }}>
                  1-Click Studio Cutouts (No Storage Needed)
                </p>
                <div className="grid grid-cols-5 gap-1.5">
                  {STUDIO_DISH_PRESETS.map((preset) => {
                    const presetUrl = resolveStudioPresetHttpsUrl(preset.file);
                    const isPicked = Boolean(
                      editingItem.imageUrl && editingItem.imageUrl.endsWith(`/studio/dishes/${preset.file}`)
                    );
                    return (
                      <button
                        key={preset.file}
                        type="button"
                        onClick={() => setEditingItem((p) => ({ ...p, imageUrl: presetUrl }))}
                        aria-label={`Use ${preset.label} studio photo`}
                        aria-pressed={isPicked}
                        className={`flex flex-col items-center gap-1 p-1.5 rounded-lg border text-center transition-colors min-h-[44px] ${
                          isPicked
                            ? "border-[var(--primary)] bg-[var(--primary-light)]"
                            : "hover:opacity-85"
                        }`}
                        style={!isPicked ? { background: "var(--bg)", borderColor: "var(--border)" } : undefined}
                      >
                        <Image
                          src={`/studio/dishes/${preset.file}`}
                          alt={preset.label}
                          width={40}
                          height={40}
                          sizes="40px"
                          loading="lazy"
                          decoding="async"
                          className="w-10 h-10 object-contain"
                        />
                        <span className="text-[11px] font-medium leading-tight line-clamp-1 w-full">
                          {preset.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <label className="flex items-center gap-2 mt-2 cursor-pointer">
              <input type="checkbox" checked={editingItem.isAvailable ?? true} onChange={e => setEditingItem(p => ({...p, isAvailable: e.target.checked}))} />
              <span className="text-sm font-semibold">Available for Order</span>
            </label>

            <button type="submit" disabled={saving} className="w-full py-3 rounded-lg text-white font-bold mt-4 flex items-center justify-center transition-all hover:opacity-90 disabled:opacity-50" style={{ background: "var(--primary-fill)" }}>
              {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : "Save Menu Item"}
            </button>
          </form>
        </Modal>
      )}

      {/* Category Rename Modal */}
      {isCategoryModalOpen && editingCategory && (
        <Modal isOpen={true} onClose={() => setCategoryModalOpen(false)} title="Rename Category">
          <form onSubmit={handleSaveCategory} className="space-y-4">
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              This will update the category name across all items currently in &quot;{editingCategory.oldName}&quot;.
            </p>
            <div>
              <label className="block text-xs font-semibold mb-1">New Category Name *</label>
              <input type="text" required value={editingCategory.newName} onChange={e => setEditingCategory(p => p ? {...p, newName: e.target.value} : null)} className="w-full p-3 rounded-lg border text-sm outline-none" style={{ background: "var(--bg)", borderColor: "var(--border)" }} autoFocus />
            </div>
            <button type="submit" disabled={saving || editingCategory.newName === editingCategory.oldName} className="w-full py-3 rounded-lg text-white font-bold flex items-center justify-center transition-all hover:opacity-90 disabled:opacity-50" style={{ background: "var(--primary-fill)" }}>
              {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : "Rename Category"}
            </button>
          </form>
        </Modal>
      )}

      {/* Accessible Delete Confirmation Modal */}
      {confirmDelete && (
        <Modal
          isOpen={true}
          onClose={() => { if (!deleting) setConfirmDelete(null); }}
          title={confirmDelete.kind === "item" ? "Delete Menu Item" : "Delete Category"}
        >
          <div className="space-y-4">
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              {confirmDelete.kind === "item"
                ? `Are you sure you want to permanently delete "${confirmDelete.item.name}" from your menu?`
                : `Are you sure you want to delete category "${confirmDelete.categoryName}" and all ${confirmDelete.count} item${confirmDelete.count === 1 ? "" : "s"} inside it?`}
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmDelete(null)}
                className="inline-flex items-center justify-center min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold border disabled:opacity-50"
                style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void executeConfirmDelete()}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2 rounded-xl text-sm font-bold text-white disabled:opacity-50"
                style={{ background: "var(--error-fill)" }}
              >
                {deleting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Trash2 className="w-4 h-4" aria-hidden="true" />}
                {deleting ? "Deleting..." : "Confirm Delete"}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
