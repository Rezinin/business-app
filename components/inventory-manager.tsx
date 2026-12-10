"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createProduct, updateProduct, restockProduct, deleteProduct, updateInventoryPolicy } from "@/app/actions"
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MoreHorizontal, Trash, Edit, Search, Info, RotateCcw, Plus, Loader2 } from "lucide-react";
import { useCart } from "@/lib/cart-context"
import { BarcodeScanCaptureButton } from "./barcode-scanner";

type InventoryStats = {
  productCount: number;
  lowStockCount: number;
  totalValue: number;
};

export function InventoryManager({ inventory, stats, canAdd = true, canDelete = true }: { inventory: any[]; stats?: InventoryStats; canAdd?: boolean; canDelete?: boolean }) {
  const router = useRouter();
  const [isEditing, setIsEditing] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const [addMode, setAddMode] = useState<"new" | "restock">("new");
  const [newSku, setNewSku] = useState("");
  const [newBarcode, setNewBarcode] = useState("");
  const [editSku, setEditSku] = useState("");
  const [editBarcode, setEditBarcode] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [expandedItems, setExpandedItems] = useState<Set<string>>(new Set());
  const [savingPolicy, setSavingPolicy] = useState(false)
  const { allowNegativeInventory, setAllowNegativeInventory } = useCart()
  const [error, setError] = useState<string | null>(null);
  const [restockSearchTerm, setRestockSearchTerm] = useState("");
  const [selectedProduct, setSelectedProduct] = useState<any | null>(null);
  const [selectedProductId, setSelectedProductId] = useState("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [lowStockThreshold, setLowStockThreshold] = useState(10);
  const [showOnlyLowStock, setShowOnlyLowStock] = useState(false);
  const [submittingAction, setSubmittingAction] = useState<"create" | "restock" | "update" | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const filteredRestockInventory = inventory.filter((item) =>
    item.name.toLowerCase().includes(restockSearchTerm.toLowerCase()) ||
    (item.sku && item.sku.toLowerCase().includes(restockSearchTerm.toLowerCase())) ||
    (item.barcode && item.barcode.toLowerCase().includes(restockSearchTerm.toLowerCase()))
  );

  const toggleDescription = (id: string) => {
      const newSet = new Set(expandedItems);
      if (newSet.has(id)) {
          newSet.delete(id);
      } else {
          newSet.add(id);
      }
      setExpandedItems(newSet);
  }

  const localLowStockCount = inventory.filter(i => i.quantity <= lowStockThreshold).length;

  const filteredInventory = inventory.filter((item) => {
      const matchesSearch = item.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
                            (item.sku && item.sku.toLowerCase().includes(searchTerm.toLowerCase())) ||
                            (item.barcode && item.barcode.toLowerCase().includes(searchTerm.toLowerCase()));
      const matchesStock = showOnlyLowStock ? item.quantity <= lowStockThreshold : true;
      return matchesSearch && matchesStock;
    });

    const handleAddProductClick = () => {
      setError(null);
      if (!isAdding) {
        setAddMode("new");
        setNewSku("");
        setNewBarcode("");
        setIsAdding(true);
      } else {
        setIsAdding(false);
      }
    };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-2xl font-bold bg-gradient-to-r from-lime-600 to-emerald-600 dark:from-lime-400 dark:to-emerald-400 bg-clip-text text-transparent drop-shadow-sm">
          📦 Inventory
        </h2>

        <div className="w-fit max-w-[220px] inline-flex items-start gap-2 rounded-lg border border-lime-200 dark:border-lime-900/60 bg-white/80 dark:bg-slate-900/60 px-3 py-2 shadow-sm">
            <Checkbox
              id="allow-negative-inventory"
              checked={allowNegativeInventory}
              disabled={savingPolicy}
              onCheckedChange={async (checked) => {
                const nextValue = Boolean(checked)
                const previousValue = allowNegativeInventory
                setAllowNegativeInventory(nextValue)
                setSavingPolicy(true)
                try {
                  await updateInventoryPolicy(nextValue)
                } catch (error) {
                  console.error(error)
                  setAllowNegativeInventory(previousValue)
                  alert("Failed to update inventory policy.")
                } finally {
                  setSavingPolicy(false)
                }
              }}
            />
            <div className="space-y-0.5 min-w-0">
              <Label htmlFor="allow-negative-inventory" className="font-medium text-[13px] leading-tight">
                Allow negative inventory
              </Label>
              <p className="text-[11px] text-muted-foreground leading-snug">
                Off by default. Turn it on only if you want overselling past stock.
              </p>
            </div>
        </div>

        <div className="ml-auto flex items-center gap-2">
                  {isAdding ? (
                    <div className="flex items-center gap-2">
                      <Button
                        variant={addMode === "new" ? "default" : "outline"}
                        onClick={() => setAddMode("new")}
                        className="gap-1"
                      >
                        <Plus className="h-4 w-4" />
                        New Product
                      </Button>
                      <Button
                        variant={addMode === "restock" ? "default" : "outline"}
                        onClick={() => setAddMode("restock")}
                        className="gap-1"
                      >
                        <RotateCcw className="h-4 w-4" />
                        Add Stock
                      </Button>
                      <Button variant="outline" onClick={() => {
                        setIsAdding(false);
                        setError(null);
                        setNewSku("");
                        setRestockSearchTerm("");
                        setSelectedProduct(null);
                        setSelectedProductId("");
                        setDropdownOpen(false);
                        setAddMode("new");
                      }}>
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <Button onClick={handleAddProductClick} disabled={!canAdd}>
                      Add Product
                    </Button>
                  )}
                </div>
      </div>

      {stats && (
        <div className="grid gap-4 md:grid-cols-3">
          <Card className="border border-lime-200/70 bg-white/80 shadow-sm rounded-xl dark:border-slate-700 dark:bg-slate-900/70 hover:shadow-md transition-shadow">
            <CardHeader className="pb-2 pt-4 px-4">
              <CardTitle className="text-xs font-medium uppercase tracking-wide text-gray-600 dark:text-gray-300">Total Products</CardTitle>
            </CardHeader>
            <CardContent className="px-4 pb-4 pt-0">
              <div className="text-3xl font-bold text-lime-700 dark:text-lime-400">{stats.productCount}</div>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">in inventory</p>
            </CardContent>
          </Card>
          <Card 
            className={`border border-orange-200/70 shadow-sm rounded-xl transition-all cursor-pointer ${showOnlyLowStock ? 'bg-orange-50 dark:bg-orange-900/30 ring-2 ring-orange-400' : 'bg-white/80 dark:bg-slate-900/70 hover:shadow-md'}`}
            onClick={() => setShowOnlyLowStock(!showOnlyLowStock)}
          >
            <CardHeader className="pb-2 pt-4 px-4 flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-xs font-medium uppercase tracking-wide text-gray-600 dark:text-gray-300">
                Low Stock Items
              </CardTitle>
            </CardHeader>
            <CardContent className="px-4 pb-4 pt-0">
              <div className="flex items-end justify-between">
                <div>
                  <div className="text-3xl font-bold text-orange-600 dark:text-orange-400">{localLowStockCount}</div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    {showOnlyLowStock ? 'Filtering list...' : 'Click to filter list'}
                  </p>
                </div>
                <div className="flex items-center gap-1 bg-white dark:bg-slate-800 rounded p-1 border dark:border-slate-700 shadow-sm" onClick={e => e.stopPropagation()}>
                  <span className="text-[10px] text-muted-foreground ml-1">&le;</span>
                  <Input 
                    type="number" 
                    value={lowStockThreshold} 
                    onChange={e => setLowStockThreshold(Number(e.target.value) || 0)} 
                    className="w-14 h-6 text-xs px-1 py-0 text-center border-none focus-visible:ring-0 focus-visible:ring-offset-0 bg-transparent"
                  />
                  <span className="text-[10px] text-muted-foreground mr-1">qty</span>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card className="border border-lime-200/70 bg-white/80 shadow-sm rounded-xl dark:border-slate-700 dark:bg-slate-900/70 hover:shadow-md transition-shadow">
            <CardHeader className="pb-2 pt-4 px-4">
              <CardTitle className="text-xs font-medium uppercase tracking-wide text-gray-600 dark:text-gray-300">Total Value</CardTitle>
            </CardHeader>
            <CardContent className="px-4 pb-4 pt-0">
              <div className="text-3xl font-bold text-lime-700 dark:text-lime-400">₵{stats.totalValue.toFixed(2)}</div>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">inventory value</p>
            </CardContent>
          </Card>
        </div>
      )}

      <div className="relative">
        <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input
          placeholder="Search products by name or SKU..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="pl-8"
        />
      </div>

      {isAdding && addMode === "new" && (
              <Card>
                <CardHeader>
                  <CardTitle>Add New Product</CardTitle>
                </CardHeader>
                <CardContent>
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (submittingRef.current) return;
                      submittingRef.current = true;
                      setSubmittingAction("create");
                      setError(null);
                      try {
                        const formData = new FormData(e.currentTarget);
                        const result = await createProduct(formData);
                        if (result && !result.success) {
                          setError(result.error || "Failed to create product");
                        } else {
                          setNewSku("");
                          setNewBarcode("");
                          setIsAdding(false);
                          router.refresh();
                        }
                      } catch (err: any) {
                        setError(err.message || "Failed to create product");
                      } finally {
                        setSubmittingAction(null);
                        submittingRef.current = false;
                      }
                    }}
                    className="grid gap-4"
                  >
                    {error && (
                      <div className="bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 p-3 rounded-lg text-sm font-medium">
                        {error}
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label htmlFor="name">Name</Label>
                        <Input id="name" name="name" required />
                      </div>
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <Label htmlFor="barcode">Barcode (Scannable)</Label>
                          <BarcodeScanCaptureButton onCaptured={(code) => setNewBarcode(code)} />
                        </div>
                        <Input
                          id="barcode"
                          name="barcode"
                          value={newBarcode}
                          onChange={(e) => setNewBarcode(e.target.value)}
                          placeholder="e.g. 5000112630792 or scan"
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="sku">Internal SKU</Label>
                        <Input
                          id="sku"
                          name="sku"
                          value={newSku}
                          onChange={(e) => setNewSku(e.target.value)}
                          placeholder="e.g. GUI-625 (auto if blank)"
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="price">Price</Label>
                        <Input id="price" name="price" type="number" step="0.01" required />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="quantity">Quantity</Label>
                        <Input id="quantity" name="quantity" type="number" required />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="description">Description</Label>
                      <Input id="description" name="description" />
                    </div>
                    <Button type="submit" disabled={submittingAction !== null}>
                      {submittingAction === "create" ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Saving Product...
                        </>
                      ) : (
                        "Save Product"
                      )}
                    </Button>
                  </form>
                </CardContent>
              </Card>
            )}

            {isAdding && addMode === "restock" && (
                          <Card>
                            <CardHeader>
                              <CardTitle>Add Stock to Existing Product</CardTitle>
                            </CardHeader>
                            <CardContent>
                              <form
                                onSubmit={async (e) => {
                                  e.preventDefault();
                                  if (!selectedProductId) {
                                    setError("Please select a product to restock.");
                                    return;
                                  }
                                  if (submittingRef.current) return;
                                  submittingRef.current = true;
                                  setSubmittingAction("restock");
                                  setError(null);
                                  try {
                                    const formData = new FormData(e.currentTarget);
                                    await restockProduct(formData);
                                    router.refresh();
                                    setRestockSearchTerm("");
                                    setSelectedProduct(null);
                                    setSelectedProductId("");
                                    setDropdownOpen(false);
                                    setIsAdding(false);
                                    setAddMode("new");
                                  } catch (err: any) {
                                    setError(err.message || "Failed to add stock");
                                  } finally {
                                    setSubmittingAction(null);
                                    submittingRef.current = false;
                                  }
                                }}
                    className="grid gap-4"
                  >
                    {error && (
                      <div className="bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 p-3 rounded-lg text-sm font-medium">
                        {error}
                      </div>
                    )}
                    <div className="space-y-2 relative">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="product-search-input">Search & Select Product</Label>
                        <BarcodeScanCaptureButton
                          onCaptured={(code) => {
                            const match = inventory.find(
                              (item) =>
                                (item.sku && item.sku.toLowerCase() === code.toLowerCase()) ||
                                item.id === code ||
                                (item.name && item.name.toLowerCase() === code.toLowerCase())
                            );
                            if (match) {
                              setSelectedProductId(match.id);
                              setSelectedProduct(match);
                              setRestockSearchTerm(`${match.name} (SKU: ${match.sku})`);
                              setDropdownOpen(false);
                            } else {
                              setRestockSearchTerm(code);
                              setDropdownOpen(true);
                            }
                          }}
                        />
                      </div>
                      <div className="relative">
                        <Input
                          id="product-search-input"
                          placeholder="Type product name or SKU..."
                          value={restockSearchTerm}
                          onChange={(e) => {
                            const val = e.target.value;
                            setRestockSearchTerm(val);
                            setDropdownOpen(true);
                            if (!val) {
                              setSelectedProductId("");
                              setSelectedProduct(null);
                            }
                          }}
                          onFocus={() => {
                            setDropdownOpen(true);
                          }}
                          onBlur={() => {
                            // Delay closing to allow clicking options to register first
                            setTimeout(() => setDropdownOpen(false), 200);
                          }}
                          required={!selectedProductId}
                          autoComplete="off"
                        />
                        {/* Hidden input to pass product ID in form submit */}
                        <input type="hidden" name="id" value={selectedProductId} required />

                        {dropdownOpen && filteredRestockInventory.length > 0 && (
                          <div className="absolute z-50 w-full mt-1 max-h-60 overflow-y-auto rounded-md border border-border bg-popover text-popover-foreground shadow-md outline-none">
                            <ul className="p-1">
                              {filteredRestockInventory.map((item) => (
                                <li
                                  key={item.id}
                                  onMouseDown={(e) => {
                                    e.preventDefault(); // Prevent input blur before selection registers
                                    setSelectedProductId(item.id);
                                    setSelectedProduct(item);
                                    setRestockSearchTerm(`${item.name} (SKU: ${item.sku})`);
                                    setDropdownOpen(false);
                                  }}
                                  className="relative flex w-full cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-sm outline-none hover:bg-accent hover:text-accent-foreground"
                                >
                                  <div>
                                    <div className="font-medium">{item.name}</div>
                                    <div className="text-xs text-muted-foreground">
                                      SKU: {item.sku} | Qty: {item.quantity} | Price: ₵{item.price}
                                    </div>
                                  </div>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                      {selectedProduct && (
                        <p className="text-xs text-lime-600 dark:text-lime-400 font-medium mt-1">
                          Selected: {selectedProduct.name}
                        </p>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label htmlFor="name">Name</Label>
                        <Input id="name" name="name" value={selectedProduct?.name || ""} disabled className="bg-muted" />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="sku">SKU</Label>
                        <Input id="sku" name="sku" value={selectedProduct?.sku || ""} disabled className="bg-muted" />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="price">Price</Label>
                        <Input id="price" name="price" type="number" step="0.01" value={selectedProduct?.price || ""} disabled className="bg-muted" />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="currentQuantity">Current Quantity</Label>
                        <Input id="currentQuantity" name="currentQuantity" type="number" value={selectedProduct?.quantity || ""} disabled className="bg-muted" />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="quantity">Additional Quantity to Add</Label>
                      <Input id="quantity" name="quantity" type="number" required min="1" placeholder="Enter quantity to add" />
                      <p className="text-sm text-muted-foreground">This will be added to the current stock quantity.</p>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="description">Description</Label>
                      <Input id="description" name="description" value={selectedProduct?.description || ""} disabled className="bg-muted" />
                    </div>
                    <div className="flex gap-2">
                      <Button type="submit" disabled={submittingAction !== null}>
                        {submittingAction === "restock" ? (
                          <>
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            Adding Stock...
                          </>
                        ) : (
                          "Add Stock"
                        )}
                      </Button>
                      <Button type="button" variant="outline" disabled={submittingAction !== null} onClick={() => {
                        setRestockSearchTerm("");
                        setSelectedProduct(null);
                        setSelectedProductId("");
                        setDropdownOpen(false);
                        setAddMode("new");
                        setIsAdding(false);
                        setError(null);
                      }}>
                        Cancel
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>
            )}

      <div className="grid gap-4">
        {filteredInventory.map((item) => (
          <Card key={item.id}>
            <CardContent className="p-4">
              {isEditing === item.id ? (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (submittingRef.current) return;
                    submittingRef.current = true;
                    setSubmittingAction("update");
                    setError(null);
                    try {
                      const formData = new FormData(e.currentTarget);
                      const result = await updateProduct(formData);
                      if (result && !result.success) {
                        setError(result.error || "Failed to update product");
                      } else {
                        setIsEditing(null);
                        setEditSku("");
                        setEditBarcode("");
                        router.refresh();
                      }
                    } catch (err: any) {
                      setError(err.message || "Failed to update product");
                    } finally {
                      setSubmittingAction(null);
                      submittingRef.current = false;
                    }
                  }}
                  className="grid gap-4"
                >
                  {error && (
                    <div className="bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 p-3 rounded-lg text-sm font-medium">
                      {error}
                    </div>
                  )}
                  <input type="hidden" name="id" value={item.id} />
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label>Name</Label>
                      <Input name="name" defaultValue={item.name} required />
                    </div>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <Label>Barcode (Scannable)</Label>
                        <BarcodeScanCaptureButton onCaptured={(code) => setEditBarcode(code)} />
                      </div>
                      <Input
                        name="barcode"
                        value={editBarcode}
                        onChange={(e) => setEditBarcode(e.target.value)}
                        placeholder="Scan or enter barcode"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>Internal SKU</Label>
                      <Input
                        name="sku"
                        value={editSku}
                        onChange={(e) => setEditSku(e.target.value)}
                        required
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>Price</Label>
                      <Input name="price" type="number" step="0.01" defaultValue={item.price} required />
                    </div>
                    <div className="space-y-2">
                      <Label>Quantity</Label>
                      <Input name="quantity" type="number" defaultValue={item.quantity} required />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label>Description</Label>
                    <Input name="description" defaultValue={item.description} />
                  </div>
                  <div className="flex gap-2">
                    <Button type="submit" disabled={submittingAction !== null}>
                      {submittingAction === "update" ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Saving Changes...
                        </>
                      ) : (
                        "Save Changes"
                      )}
                    </Button>
                    <Button type="button" variant="outline" disabled={submittingAction !== null} onClick={() => { setIsEditing(null); setEditSku(""); setEditBarcode(""); setError(null); }}>
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : (
                <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 md:gap-0">
                  <div>
                    <h3 className="font-bold text-lg flex items-center gap-2">
                        {item.name}
                        {item.description && (
                            <button 
                                onClick={() => toggleDescription(item.id)}
                                className="p-1 hover:bg-muted rounded-full transition-colors"
                                title="Toggle description"
                            >
                                <Info className={`h-4 w-4 ${expandedItems.has(item.id) ? "text-primary" : "text-muted-foreground"}`} />
                                <span className="sr-only">Info</span>
                            </button>
                        )}
                    </h3>
                    {expandedItems.has(item.id) && item.description && (
                        <div className="mt-2 mb-2 p-3 bg-muted/50 rounded-md text-sm text-muted-foreground border border-border max-w-md">
                            {item.description}
                        </div>
                    )}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground mt-1">
                      <span>SKU: <span className="font-mono text-foreground font-medium">{item.sku || "—"}</span></span>
                      {item.barcode && (
                        <span className="inline-flex items-center gap-1 font-mono text-xs bg-muted px-2 py-0.5 rounded border border-border">
                          #{item.barcode}
                        </span>
                      )}
                    </div>
                    <div className="mt-2 space-x-4 text-sm">
                      <span>Price: ₵{item.price}</span>
                      <span>Qty: {item.quantity}</span>
                    </div>
                  </div>
                  <div className="flex gap-2 items-center w-full md:w-auto">
                    {canDelete && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" className="h-8 w-8 p-0">
                            <span className="sr-only">Open menu</span>
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onClick={() => { setIsEditing(item.id); setEditSku(item.sku || ""); setEditBarcode(item.barcode || ""); setError(null); }}>
                            <Edit className="mr-2 h-4 w-4" />
                            Edit
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className="text-red-600"
                            disabled={deletingId === item.id}
                            onClick={async () => {
                              if (deletingId === item.id) return;
                              if (confirm("Are you sure?")) {
                                setDeletingId(item.id);
                                try {
                                  await deleteProduct(item.id);
                                  router.refresh();
                                } finally {
                                  setDeletingId(null);
                                }
                              }
                            }}
                          >
                            <Trash className="mr-2 h-4 w-4" />
                            {deletingId === item.id ? "Deleting..." : "Delete"}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        ))}
        {filteredInventory.length === 0 && !isAdding && (
            <div className="text-center p-8 text-muted-foreground">
                No products found.
            </div>
        )}
      </div>
    </div>
  );
}
