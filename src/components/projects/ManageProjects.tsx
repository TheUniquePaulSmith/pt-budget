'use client';

import React, { useEffect, useState } from 'react';
import {
  Box,
  Typography,
  Button,
  TextField,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Card,
  CardContent,
  Chip,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  IconButton,
  Accordion,
  AccordionSummary,
  AccordionDetails,
  List,
  ListItem,
  ListItemText,
  Divider,
  Alert,
  TablePagination,
  CircularProgress,
} from '@mui/material';
import {
  Add as AddIcon,
  Edit as EditIcon,
  Delete as DeleteIcon,
  ExpandMore as ExpandMoreIcon,
  Home as HomeIcon,
} from '@mui/icons-material';
import { useTranslation } from 'react-i18next';
import { useBudgetFundsSlice, useProjectsSlice } from '@/contexts/useDatabaseSlices';
import { useFormatters } from '@/contexts/useFormatters';
import { Project, Transaction, ProjectCosts } from '@/types/database';
import type { BudgetFundStatus } from '@/types/budgetCarry';
import { currentMonthKey } from '@/lib/budgetCarry';
import { logger } from '@/lib/logging';
import {
  EMPTY_BUDGET_FUND_FORM,
  budgetFundColumnsFromForm,
  budgetFundFormFromEntity,
  type BudgetFundFormValue,
} from '@/components/budget/BudgetFundFields';
import { BudgetFundSummary } from '@/components/budget/BudgetFundSummary';
import { ProjectBudgetFields } from './ProjectBudgetFields';
import { AmountField } from '@/components/common/Form';

const log = logger.child({ component: 'ManageProjects' });

// Values and ordering only; labels resolve through `projects:category.*` /
// `projects:status.*` at render time.
const PROJECT_CATEGORIES: ReadonlyArray<Project['project_category']> = [
  'plumbing',
  'electrical',
  'hvac',
  'roofing',
  'flooring',
  'painting',
  'landscaping',
  'general_contractor',
  'other',
];

const PROJECT_STATUSES: ReadonlyArray<{ value: Project['status']; color: string }> = [
  { value: 'planning', color: '#2196f3' },
  { value: 'in_progress', color: '#ff9800' },
  { value: 'completed', color: '#4caf50' },
  { value: 'on_hold', color: '#9e9e9e' },
];

interface ProjectFormData {
  name: string;
  company_name: string;
  contact_details: string;
  project_category: Project['project_category'];
  status: Project['status'];
  start_date: string;
  end_date: string;
  estimated_cost: string;
  actual_cost: string;
  notes: string;
  fund: BudgetFundFormValue;
}

const INITIAL_FORM_DATA: ProjectFormData = {
  name: '',
  company_name: '',
  contact_details: '',
  project_category: 'other',
  status: 'planning',
  start_date: '',
  end_date: '',
  estimated_cost: '',
  actual_cost: '',
  notes: '',
  fund: EMPTY_BUDGET_FUND_FORM,
};

const PAGE_SIZE = 10;

interface ProjectTxState {
  data: Transaction[];
  total: number;
  page: number;
  loading: boolean;
}

export default function ManageProjects() {
  const { t } = useTranslation(['projects', 'common']);
  // Project costs are totals in the default currency.
  const { money } = useFormatters();
  const {
    projects,
    transactionVersion,
    getTransactionsByProjectPaginated,
    getAllProjectCosts,
    addProject,
    updateProject,
    deleteProject,
  } = useProjectsSlice();
  const { categories, budgetVersion, getFundStatus } = useBudgetFundsSlice();

  const [open, setOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [formData, setFormData] = useState<ProjectFormData>(INITIAL_FORM_DATA);

  const [allCosts, setAllCosts] = useState<Record<number, ProjectCosts>>({});
  const [expandedProject, setExpandedProject] = useState<number | false>(false);
  const [projectTx, setProjectTx] = useState<Record<number, ProjectTxState>>({});
  const [fundStatus, setFundStatus] = useState<Record<number, BudgetFundStatus>>({});

  // Savings-fund balances for linked projects, as of the current month
  useEffect(() => {
    let cancelled = false;
    getFundStatus(currentMonthKey()).then((funds) => {
      if (cancelled) return;
      const map: Record<number, BudgetFundStatus> = {};
      for (const fund of funds) {
        if (fund.entity_type === 'project') map[fund.entity_id] = fund;
      }
      setFundStatus(map);
    }).catch((error) => {
      log.error('Failed to load project fund status', { operation: 'loadProjectFunds', error });
    });
    return () => { cancelled = true; };
  }, [projects, transactionVersion, budgetVersion, getFundStatus]);

  // Load all project costs whenever projects or transactions change
  useEffect(() => {
    let cancelled = false;
    getAllProjectCosts().then(costs => {
      if (!cancelled) {
        const map: Record<number, ProjectCosts> = {};
        costs.forEach(c => { map[c.project_id] = c; });
        setAllCosts(map);
      }
    }).catch(err => console.error('Failed to load project costs:', err));
    return () => { cancelled = true; };
  }, [projects, transactionVersion, getAllProjectCosts]);

  // Load transactions for a project when its accordion opens
  const loadProjectTransactions = async (projectId: number, page: number) => {
    setProjectTx(prev => ({
      ...prev,
      [projectId]: { ...prev[projectId], loading: true, page },
    }));
    try {
      const { data, total } = await getTransactionsByProjectPaginated(projectId, page, PAGE_SIZE);
      setProjectTx(prev => ({
        ...prev,
        [projectId]: { data, total, page, loading: false },
      }));
    } catch (err) {
      console.error('Failed to load project transactions:', err);
      setProjectTx(prev => ({
        ...prev,
        [projectId]: { ...prev[projectId], loading: false },
      }));
    }
  };

  const handleAccordionChange = (projectId: number) => (_: React.SyntheticEvent, isExpanded: boolean) => {
    setExpandedProject(isExpanded ? projectId : false);
    if (isExpanded && !projectTx[projectId]) {
      loadProjectTransactions(projectId, 0);
    }
  };

  const handleOpen = (project?: Project) => {
    if (project) {
      setEditingProject(project);
      setFormData({
        name: project.name,
        company_name: project.company_name,
        contact_details: project.contact_details,
        project_category: project.project_category,
        status: project.status,
        start_date: project.start_date || '',
        end_date: project.end_date || '',
        estimated_cost: project.estimated_cost?.toString() || '',
        actual_cost: project.actual_cost?.toString() || '',
        notes: project.notes || '',
        fund: budgetFundFormFromEntity(project),
      });
    } else {
      setEditingProject(null);
      setFormData(INITIAL_FORM_DATA);
    }
    setOpen(true);
  };

  const handleClose = () => {
    setOpen(false);
    setEditingProject(null);
    setFormData(INITIAL_FORM_DATA);
  };

  const handleSubmit = async () => {
    try {
      const projectData = {
        name: formData.name.trim(),
        company_name: formData.company_name.trim(),
        contact_details: formData.contact_details.trim(),
        project_category: formData.project_category,
        status: formData.status,
        start_date: formData.start_date.trim() || undefined,
        end_date: formData.end_date.trim() || undefined,
        estimated_cost: formData.estimated_cost.trim() ? parseFloat(formData.estimated_cost) : undefined,
        actual_cost: formData.actual_cost.trim() ? parseFloat(formData.actual_cost) : undefined,
        notes: formData.notes.trim() || undefined,
        ...budgetFundColumnsFromForm(formData.fund),
      };

      if (editingProject) {
        await updateProject(editingProject.id, projectData);
      } else {
        await addProject(projectData);
      }
      handleClose();
    } catch (error) {
      console.error('Failed to save project:', error);
    }
  };

  const handleDelete = async (project: Project) => {
    if (confirm(t('manage.deleteConfirm', { name: project.name }))) {
      try {
        await deleteProject(project.id);
      } catch (error) {
        console.error('Failed to delete project:', error);
      }
    }
  };

  const handleInputChange = (field: keyof ProjectFormData) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setFormData(prev => ({ ...prev, [field]: event.target.value }));
  };

  const getStatusColor = (status: Project['status']) => {
    return PROJECT_STATUSES.find(s => s.value === status)?.color || '#9e9e9e';
  };
  const categoryLabel = (category: Project['project_category']) => t(`category.${category}`);
  const statusLabel = (status: Project['status']) => t(`status.${status}`);

  const formatCurrency = (amount: number) => money(amount);

  return (
    <Box sx={{ p: { xs: 2, sm: 3 } }}>
      <Box sx={{
        display: 'flex',
        flexDirection: { xs: 'column', sm: 'row' },
        justifyContent: 'space-between',
        alignItems: { xs: 'stretch', sm: 'center' },
        mb: 3,
        gap: { xs: 2, sm: 0 }
      }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <HomeIcon color="primary" />
          <Typography variant="h4" component="h1" sx={{ fontSize: { xs: '1.75rem', sm: '2.125rem' } }}>
            {t('manage.title')}
          </Typography>
        </Box>
        <Button variant="contained" startIcon={<AddIcon />} onClick={() => handleOpen()} size="small" sx={{ width: { xs: '100%', sm: 'auto' } }}>
          {t('manage.addProject')}
        </Button>
      </Box>

      {projects.length === 0 ? (
        <Alert severity="info" sx={{ mt: 2 }}>
          {t('manage.empty')}
        </Alert>
      ) : (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          {projects.map((project) => {
            const costs = allCosts[project.id] || { estimated: project.estimated_cost || 0, actual: project.actual_cost || 0, transactions_total: 0 };
            const txState = projectTx[project.id];
            const isExpanded = expandedProject === project.id;

            return (
              <Card key={project.id}>
                <CardContent>
                  <Box sx={{
                    display: 'flex',
                    flexDirection: { xs: 'column', sm: 'row' },
                    justifyContent: 'space-between',
                    alignItems: { xs: 'stretch', sm: 'flex-start' },
                    mb: 2,
                    gap: { xs: 2, sm: 0 }
                  }}>
                    <Box sx={{ flex: 1 }}>
                      <Typography variant="h6" component="h2" gutterBottom>{project.name}</Typography>
                      <Typography variant="subtitle1" color="text.secondary" gutterBottom>{project.company_name}</Typography>
                      <Box sx={{ display: 'flex', gap: 1, mb: 1, flexWrap: 'wrap' }}>
                        <Chip label={categoryLabel(project.project_category)} size="small" variant="outlined" />
                        <Chip label={statusLabel(project.status)} size="small" sx={{ backgroundColor: getStatusColor(project.status), color: 'white' }} />
                      </Box>
                    </Box>
                    <Box sx={{ display: 'flex', gap: 1, justifyContent: { xs: 'flex-end', sm: 'flex-start' } }}>
                      <IconButton size="small" onClick={() => handleOpen(project)} color="primary"><EditIcon /></IconButton>
                      <IconButton size="small" onClick={() => handleDelete(project)} color="error"><DeleteIcon /></IconButton>
                    </Box>
                  </Box>

                  <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, 1fr)' }, gap: 2, mb: 2 }}>
                    <Box>
                      <Typography variant="body2" color="text.secondary">{t('manage.estimatedCost')}</Typography>
                      <Typography variant="h6">{costs.estimated > 0 ? formatCurrency(costs.estimated) : t('manage.notSet')}</Typography>
                    </Box>
                    <Box>
                      <Typography variant="body2" color="text.secondary">{t('manage.actualCost')}</Typography>
                      <Typography variant="h6">{costs.actual > 0 ? formatCurrency(costs.actual) : t('manage.notSet')}</Typography>
                    </Box>
                    <Box sx={{ minWidth: 150 }}>
                      <Typography variant="body2" color="text.secondary">{t('manage.transactionTotal')}</Typography>
                      <Typography variant="h6" color={costs.transactions_total > 0 ? 'error.main' : 'text.primary'}>
                        {formatCurrency(costs.transactions_total)}
                      </Typography>
                    </Box>
                  </Box>

                  {fundStatus[project.id] && <BudgetFundSummary fund={fundStatus[project.id]} />}

                  <Accordion expanded={isExpanded} onChange={handleAccordionChange(project.id)}>
                    <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                      <Typography variant="subtitle2">
                        {txState ? t('manage.detailsTitleWithCount', { count: txState.total }) : t('manage.detailsTitle')}
                      </Typography>
                    </AccordionSummary>
                    <AccordionDetails>
                      <Box sx={{ display: 'flex', gap: 2, mb: 2, flexWrap: 'wrap' }}>
                        <Box sx={{ flex: 1, minWidth: 250 }}>
                          <Typography variant="subtitle2" gutterBottom>{t('manage.contactDetails')}</Typography>
                          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{project.contact_details}</Typography>
                        </Box>
                        <Box sx={{ flex: 1, minWidth: 250 }}>
                          <Typography variant="subtitle2" gutterBottom>{t('manage.timeline')}</Typography>
                          <Typography variant="body2">{t('manage.start', { date: project.start_date || t('manage.notSet') })}</Typography>
                          <Typography variant="body2">{t('manage.end', { date: project.end_date || t('manage.notSet') })}</Typography>
                        </Box>
                      </Box>
                      {project.notes && (
                        <Box sx={{ mb: 2 }}>
                          <Typography variant="subtitle2" gutterBottom>{t('common:fields.notes')}</Typography>
                          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{project.notes}</Typography>
                        </Box>
                      )}

                      <Divider sx={{ my: 2 }} />
                      <Typography variant="subtitle2" gutterBottom>{t('manage.linkedTransactions')}</Typography>

                      {txState?.loading ? (
                        <Box sx={{ display: 'flex', justifyContent: 'center', p: 2 }}>
                          <CircularProgress size={24} />
                        </Box>
                      ) : txState && txState.total > 0 ? (
                        <>
                          <List dense>
                            {txState.data.map((tx) => (
                              <ListItem key={tx.id} divider>
                                <ListItemText
                                  primary={tx.description}
                                  secondary={t('manage.transactionSecondary', {
                                    date: tx.date,
                                    amount: money(Math.abs(tx.amount), tx.account_currency),
                                    category: tx.category_name || t('manage.uncategorized'),
                                  })}
                                />
                              </ListItem>
                            ))}
                          </List>
                          <TablePagination
                            component="div"
                            count={txState.total}
                            rowsPerPage={PAGE_SIZE}
                            rowsPerPageOptions={[PAGE_SIZE]}
                            page={txState.page}
                            onPageChange={(_, newPage) => loadProjectTransactions(project.id, newPage)}
                          />
                        </>
                      ) : txState ? (
                        <Typography variant="body2" color="text.secondary">{t('manage.noTransactions')}</Typography>
                      ) : null}
                    </AccordionDetails>
                  </Accordion>
                </CardContent>
              </Card>
            );
          })}
        </Box>
      )}

      <Dialog open={open} onClose={handleClose} maxWidth="md" fullWidth>
        <DialogTitle>{editingProject ? t('manage.editTitle') : t('manage.addTitle')}</DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
            <TextField fullWidth label={t('manage.projectName')} value={formData.name} onChange={handleInputChange('name')} required />
            <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
              <TextField sx={{ flex: 1, minWidth: 250 }} label={t('manage.companyName')} value={formData.company_name} onChange={handleInputChange('company_name')} required />
              <FormControl sx={{ flex: 1, minWidth: 250 }} required>
                <InputLabel>{t('manage.projectCategory')}</InputLabel>
                <Select value={formData.project_category} label={t('manage.projectCategory')} onChange={(e) => setFormData(prev => ({ ...prev, project_category: e.target.value as Project['project_category'] }))}>
                  {PROJECT_CATEGORIES.map((value) => <MenuItem key={value} value={value}>{t(`category.${value}`)}</MenuItem>)}
                </Select>
              </FormControl>
            </Box>
            <TextField fullWidth label={t('manage.contactDetails')} value={formData.contact_details} onChange={handleInputChange('contact_details')} multiline rows={3} placeholder={t('manage.contactPlaceholder')} required />
            <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
              <FormControl sx={{ flex: 1, minWidth: 250 }}>
                <InputLabel>{t('common:fields.status')}</InputLabel>
                <Select value={formData.status} label={t('common:fields.status')} onChange={(e) => setFormData(prev => ({ ...prev, status: e.target.value as Project['status'] }))}>
                  {PROJECT_STATUSES.map((s) => <MenuItem key={s.value} value={s.value}>{t(`status.${s.value}`)}</MenuItem>)}
                </Select>
              </FormControl>
              <TextField sx={{ flex: 1, minWidth: 250 }} label={t('manage.startDate')} type="date" value={formData.start_date} onChange={handleInputChange('start_date')} InputLabelProps={{ shrink: true }} />
            </Box>
            <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
              <TextField sx={{ flex: 1, minWidth: 250 }} label={t('manage.endDate')} type="date" value={formData.end_date} onChange={handleInputChange('end_date')} InputLabelProps={{ shrink: true }} />
              <AmountField sx={{ flex: 1, minWidth: 250 }} label={t('manage.estimatedCost')} value={formData.estimated_cost} onValueChange={(estimated_cost) => setFormData((prev) => ({ ...prev, estimated_cost }))} />
            </Box>
            <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
              <AmountField sx={{ flex: 1, minWidth: 250 }} label={t('manage.actualCost')} value={formData.actual_cost} onValueChange={(actual_cost) => setFormData((prev) => ({ ...prev, actual_cost }))} />
            </Box>
            <TextField fullWidth label={t('common:fields.notes')} value={formData.notes} onChange={handleInputChange('notes')} multiline rows={3} placeholder={t('manage.notesPlaceholder')} />
            <ProjectBudgetFields
              categories={categories}
              value={formData.fund}
              onChange={(fund) => setFormData(prev => ({ ...prev, fund }))}
              startDate={formData.start_date}
            />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleClose}>{t('common:actions.cancel')}</Button>
          <Button onClick={handleSubmit} variant="contained" disabled={!formData.name || !formData.company_name || !formData.contact_details}>
            {editingProject ? t('manage.updateProject') : t('manage.addProject')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
