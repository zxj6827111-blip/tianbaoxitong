import React from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { finalApi } from '../../services/finalApi';

export function FinalEntry() {
  const { user } = useAuth();
  const [enabled, setEnabled] = React.useState(false);
  React.useEffect(() => {
    let active = true;
    const roles = user?.roles ?? [user?.role];
    if (user?.can_create_final && !roles.includes('viewer') &&
        roles.some(r => r && ['admin', 'maintainer', 'reporter'].includes(r))) {
      void finalApi<{ enabled: boolean }>('/status').then(data => {
        if (active) setEnabled(data.enabled);
      }).catch(() => {});
    }
    return () => { active = false; };
  }, [user]);
  return enabled ? <Link to="/final" className="shrink-0 px-3 py-2 text-sm font-semibold rounded-lg text-teal-800 bg-teal-50 hover:bg-teal-100">决算填报</Link> : null;
}
