import { createContext, useContext } from "react";

export const StaffContext = createContext(null);
export const useStaffAccess = () => useContext(StaffContext);
