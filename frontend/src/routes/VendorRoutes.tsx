import { Navigate, Route, Routes } from "react-router-dom";
import VendorAnalyticsPage from "../pages/vendor/VendorAnalyticsPage";
import VendorDashboard from "../pages/vendor/VendorDashboard";
import VendorProductManagement from "../pages/vendor/VendorProductManagement";
import VendorStoreManagement from "../pages/vendor/VendorStoreManagement";
import CouponsPage from "../pages/vendor/CouponsPage";
import OrdersPage from "../pages/admin/OrdersPage";
import ReturnsPage from "../pages/admin/ReturnsPage";
import CustomerReviewsPage from "../pages/admin/CustomerReviewsPage";
import VendorCollectionsPage from "../pages/vendor/VendorCollectionsPage";
import VendorPayoutsPage from "../pages/vendor/VendorPayoutsPage";
import VendorLayout from "../components/vendor/VendorLayout";
import { RequirePermission } from "../components/Can";
import { DashboardPageUnavailable } from "./DashboardPageUnavailable";

export default function VendorRoutes() {
  return (
    <VendorLayout>
      <Routes>
        <Route path="/" element={<VendorDashboard />} />
        <Route path="analytics" element={<RequirePermission perm="analytics.view"><VendorAnalyticsPage /></RequirePermission>} />
        <Route path="analytics/sales" element={<Navigate to="/vendor/analytics" replace />} />
        <Route path="analytics/products" element={<Navigate to="/vendor/analytics" replace />} />
        <Route path="store" element={<VendorStoreManagement />} />
        <Route path="products" element={<VendorProductManagement key="products" />} />
        <Route path="products/add" element={
          <RequirePermission perm="products.create">
            <VendorProductManagement key="add-product" openCreation />
          </RequirePermission>
        } />
        <Route path="products/edit/:id" element={<Navigate to="/vendor/products" replace />} />
        <Route path="products/inventory" element={<Navigate to="/vendor/products" replace />} />
        <Route path="collections" element={<VendorCollectionsPage />} />
        <Route path="orders" element={<OrdersPage key="orders" />} />
        <Route path="orders/pending" element={<OrdersPage key="pending" initialStatus="pending" />} />
        <Route path="orders/processing" element={<OrdersPage key="processing" initialStatus="processing" />} />
        <Route path="orders/completed" element={<OrdersPage key="completed" initialStatus="delivered" />} />
        <Route path="returns" element={<ReturnsPage />} />
        <Route path="payouts" element={<VendorPayoutsPage />} />
        <Route path="reviews" element={
          <RequirePermission perm="reviews.view"><CustomerReviewsPage /></RequirePermission>
        } />
        <Route path="marketing/coupons" element={
          <RequirePermission perm="coupons.view"><CouponsPage /></RequirePermission>
        } />
        <Route path="settings" element={<Navigate to="/vendor/store" replace />} />
        <Route path="settings/profile" element={<Navigate to="/vendor/store" replace />} />
        <Route path="settings/billing" element={<Navigate to="/vendor/payouts" replace />} />
        <Route path="support" element={<Navigate to="/contact" replace />} />
        <Route path="*" element={<DashboardPageUnavailable dashboard="/vendor" />} />
      </Routes>
    </VendorLayout>
  );
}
