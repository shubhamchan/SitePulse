import { Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth.jsx';
import { ToastProvider, Spinner, EmptyState } from './components/ui.jsx';
import Layout from './components/Layout.jsx';
import Login from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
import EngineerHome from './pages/EngineerHome.jsx';
import Projects from './pages/Projects.jsx';
import ProjectDetail from './pages/ProjectDetail.jsx';
import Calls from './pages/Calls.jsx';
import CallPage from './pages/CallPage.jsx';
import Messages from './pages/Messages.jsx';
import Engineers from './pages/Engineers.jsx';
import Settings from './pages/Settings.jsx';
import ActivityDetail from './pages/ActivityDetail.jsx';
import Reports from './pages/Reports.jsx';
import ActionItems from './pages/ActionItems.jsx';
import Portfolio from './pages/dashboards/Portfolio.jsx';
import BuildingProgress from './pages/dashboards/BuildingProgress.jsx';
import Constraints from './pages/dashboards/Constraints.jsx';
import Productivity from './pages/dashboards/Productivity.jsx';
import MonthlyPlan from './pages/dashboards/MonthlyPlan.jsx';
import { BuildingsList, BuildingEdit } from './pages/Buildings.jsx';

function AdminOnly({ children }) {
  const { isAdmin } = useAuth();
  return isAdmin ? children : <Navigate to="/" replace />;
}

function AppRoutes() {
  const { user, loading, isAdmin } = useAuth();
  if (loading) return <div className="splash"><Spinner label="Loading Site…" /></div>;
  if (!user) return <Login />;
  return (
    <Layout>
      <Routes>
        <Route path="/" element={isAdmin ? <Dashboard /> : <EngineerHome />} />
        <Route path="/projects" element={<Projects />} />
        <Route path="/projects/:id" element={<ProjectDetail />} />
        <Route path="/activities/:id" element={<ActivityDetail />} />
        <Route path="/reports" element={<AdminOnly><Reports /></AdminOnly>} />
        <Route path="/actions" element={<AdminOnly><ActionItems /></AdminOnly>} />
        <Route path="/dashboards/portfolio" element={<AdminOnly><Portfolio /></AdminOnly>} />
        <Route path="/dashboards/building" element={<AdminOnly><BuildingProgress /></AdminOnly>} />
        <Route path="/dashboards/constraints" element={<AdminOnly><Constraints /></AdminOnly>} />
        <Route path="/dashboards/productivity" element={<AdminOnly><Productivity /></AdminOnly>} />
        <Route path="/dashboards/monthly-plan" element={<AdminOnly><MonthlyPlan /></AdminOnly>} />
        <Route path="/buildings" element={<AdminOnly><BuildingsList /></AdminOnly>} />
        <Route path="/buildings/:id" element={<AdminOnly><BuildingEdit /></AdminOnly>} />
        <Route path="/calls" element={<Calls />} />
        <Route path="/calls/:id" element={<CallPage />} />
        <Route path="/messages" element={<Messages />} />
        <Route path="/messages/:engineerId" element={<Messages />} />
        <Route path="/engineers" element={<AdminOnly><Engineers /></AdminOnly>} />
        <Route path="/settings" element={<AdminOnly><Settings /></AdminOnly>} />
        <Route path="*" element={<EmptyState title="Page not found" text="The page you opened does not exist." />} />
      </Routes>
    </Layout>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </ToastProvider>
  );
}
