import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { EnableNotificationsBanner } from '@/components/EnableNotificationsBanner';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { useCurrentEmployee, useEmployeePunchStatus, useCreateTimePunch, useTimePunches, type CreateTimePunchInput } from '@/hooks/useTimePunches';
import { Clock, LogIn, LogOut, Coffee, PlayCircle, AlertCircle, Camera, MapPin, MapPinOff, Shield, CheckCircle, Loader2 } from 'lucide-react';
import { format } from 'date-fns';
import { useToast } from '@/hooks/use-toast';
import { collectPunchContext, punchContextLocation } from '@/utils/punchContext';
import type { PunchGeofenceResult } from '@/utils/punchContext';
import { useGeofenceCheck } from '@/hooks/useGeofenceCheck';
import type { GeofenceResult } from '@/hooks/useGeofenceCheck';

// Keeps the geofence position, so the punch still has coordinates when the
// quick GPS read fails (the native geofence read uses a separate provider).
const toPunchGeofenceResult = (result: GeofenceResult): PunchGeofenceResult | undefined =>
  result.checked
    ? {
        distanceMeters: result.distanceMeters,
        within: result.within,
        latitude: result.userLat,
        longitude: result.userLng,
      }
    : undefined;

const EmployeeClock = () => {
  const { selectedRestaurant } = useRestaurantContext();
  const restaurantId = selectedRestaurant?.restaurant_id || null;
  const [currentTime, setCurrentTime] = useState(new Date());
  const [showCameraDialog, setShowCameraDialog] = useState(false);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [capturedPhoto, setCapturedPhoto] = useState<string | null>(null);
  const [pendingPunchType, setPendingPunchType] = useState<'clock_in' | 'clock_out' | null>(null);
  const [pendingGeofenceResult, setPendingGeofenceResult] = useState<PunchGeofenceResult | undefined>(undefined);
  const [geofenceWarning, setGeofenceWarning] = useState<{
    type: 'outside' | 'unavailable';
    distanceMeters?: number;
  } | null>(null);
  const [pendingLocationUnavailable, setPendingLocationUnavailable] = useState(false);
  const [failedPunch, setFailedPunch] = useState<{ payload: CreateTimePunchInput; failedAt: number } | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const failureAlertRef = useRef<HTMLDivElement>(null);
  const mainActionButtonRef = useRef<HTMLButtonElement>(null);
  const { toast } = useToast();
  const MAX_PHOTO_WIDTH = 480;
  const PHOTO_QUALITY = 0.6;
  const RETRY_MAX_AGE_MS = 5 * 60 * 1000;

  const { employee, loading: employeeLoading } = useCurrentEmployee(restaurantId);
  const { status, loading: statusLoading } = useEmployeePunchStatus(employee?.id || null);
  const createPunch = useCreateTimePunch();
  const { punches } = useTimePunches(restaurantId, employee?.id || undefined, new Date(new Date().setHours(0, 0, 0, 0)));
  const { checkLocation, checking: geofenceChecking } = useGeofenceCheck(selectedRestaurant?.restaurant ?? null);

  // Update current time every second
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  const stopCamera = useCallback(() => {
    if (cameraStream) {
      cameraStream.getTracks().forEach(track => track.stop());
      setCameraStream(null);
    }
  }, [cameraStream]);

  // Cleanup camera stream when dialog closes or component unmounts
  useEffect(() => {
    if (cameraStream && !showCameraDialog) stopCamera();
    return stopCamera;
  }, [cameraStream, showCameraDialog, stopCamera]);

  // Focus management: the failure alert never steals focus on appear (it's
  // a live region — screen readers announce it without moving focus). But
  // when it unmounts after a successful retry, if focus was resting inside
  // it (i.e. on the Try Again button that's about to disappear), the
  // browser would otherwise drop focus to <body>. `handleTryAgain` captures
  // whether focus was inside the alert *before* clearing the state that
  // unmounts it (checking in an effect after the fact would be too late —
  // React will have already removed the alert's DOM node by then) into this
  // ref; the layout effect below moves focus once the retry succeeds and
  // the main action button is back in the (post-alert) DOM.
  const focusMainActionAfterUnmountRef = useRef(false);

  useLayoutEffect(() => {
    if (failedPunch || createPunch.isPending) return;
    if (!focusMainActionAfterUnmountRef.current) return;

    focusMainActionAfterUnmountRef.current = false;
    mainActionButtonRef.current?.focus();
  }, [failedPunch, createPunch.isPending]);

  const startCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: 640, height: 480 }
      });
      setCameraStream(stream);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
    } catch (error) {
      console.error('Camera access error:', error);
      toast({
        title: 'Camera Not Available',
        description: 'Unable to access camera. You can still clock in without a photo.',
        variant: 'default',
      });
    }
  };

  const capturePhoto = () => {
    if (videoRef.current && canvasRef.current) {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      const sourceWidth = video.videoWidth || 640;
      const sourceHeight = video.videoHeight || 480;
      const scale = Math.min(1, MAX_PHOTO_WIDTH / sourceWidth);
      const targetWidth = Math.max(1, Math.round(sourceWidth * scale));
      const targetHeight = Math.max(1, Math.round(sourceHeight * scale));
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const context = canvas.getContext('2d');
      if (context) {
        context.drawImage(video, 0, 0, targetWidth, targetHeight);
        const photoData = canvas.toDataURL('image/jpeg', PHOTO_QUALITY);
        setCapturedPhoto(photoData);
      }
    }
  };

  const retakePhoto = () => {
    setCapturedPhoto(null);
  };

  const handleInitiatePunch = async (punchType: 'clock_in' | 'clock_out') => {
    // Run geofence check before allowing clock-in
    if (punchType === 'clock_in') {
      const geofenceResult = await checkLocation();

      if (geofenceResult.action === 'block') {
        toast({
          title: 'Location Required',
          description: 'You must be at the restaurant to clock in.',
          variant: 'destructive',
        });
        return;
      }

      if (geofenceResult.action === 'warn') {
        // Show confirmation dialog instead of toast
        setPendingPunchType(punchType);
        setPendingGeofenceResult(toPunchGeofenceResult(geofenceResult));
        setPendingLocationUnavailable(false);
        setGeofenceWarning({ type: 'outside', distanceMeters: geofenceResult.distanceMeters });
        return;
      }

      if (geofenceResult.locationUnavailable) {
        // Show location unavailable dialog
        setPendingPunchType(punchType);
        setPendingGeofenceResult(undefined);
        setPendingLocationUnavailable(true);
        setGeofenceWarning({ type: 'unavailable' });
        return;
      }

      setPendingGeofenceResult(toPunchGeofenceResult(geofenceResult));
      setPendingLocationUnavailable(false);
    } else {
      setPendingGeofenceResult(undefined);
      setPendingLocationUnavailable(false);
    }

    setPendingPunchType(punchType);
    setShowCameraDialog(true);
    setCapturedPhoto(null);
    // Start camera automatically
    setTimeout(startCamera, 100);
  };

  const handleProceedAfterWarning = () => {
    setGeofenceWarning(null);
    setShowCameraDialog(true);
    setCapturedPhoto(null);
    setTimeout(startCamera, 100);
  };

  const handleCancelWarning = () => {
    setGeofenceWarning(null);
    setPendingPunchType(null);
    setPendingGeofenceResult(undefined);
    setPendingLocationUnavailable(false);
  };

  // Shared by the initial confirm and Try Again: records the payload on
  // failure (for retry) and clears it on success. `resetFocusRef` is only
  // relevant for the retry path — resets the focus-preservation flag if the
  // retry itself fails, so a subsequent unmount doesn't move focus based on
  // stale state.
  const mutatePunch = (payload: CreateTimePunchInput, resetFocusRef = false) => {
    createPunch.mutate(payload, {
      onError: () => {
        if (resetFocusRef) focusMainActionAfterUnmountRef.current = false;
        setFailedPunch({ payload, failedAt: Date.now() });
      },
      onSuccess: () => {
        setFailedPunch(null);
      },
    });
  };

  const handleConfirmPunch = async () => {
    if (!restaurantId || !employee || !pendingPunchType) return;

    // Close dialog immediately for better UX
    setShowCameraDialog(false);
    const photoToProcess = capturedPhoto;
    const punchType = pendingPunchType;
    const geofenceResult = pendingGeofenceResult;
    const locationUnavailable = pendingLocationUnavailable;

    setPendingPunchType(null);
    setCapturedPhoto(null);
    setPendingGeofenceResult(undefined);
    setPendingLocationUnavailable(false);
    stopCamera();

    const contextPromise = collectPunchContext(3000);

    // Convert photo in background
    let photoBlobPromise: Promise<Blob | undefined> = Promise.resolve(undefined);
    if (photoToProcess) {
      photoBlobPromise = fetch(photoToProcess)
        .then(response => response.blob())
        .catch(error => {
          console.error('Error converting photo to blob:', error);
          return undefined;
        });
    }

    // Wait for both with a maximum total time of 3 seconds
    Promise.race([
      Promise.all([contextPromise, photoBlobPromise]),
      new Promise<[undefined, undefined]>(resolve => setTimeout(() => resolve([undefined, undefined]), 3000))
    ]).then(([context, photoBlob]) => {
      const payload: CreateTimePunchInput = {
        restaurant_id: restaurantId,
        employee_id: employee.id,
        punch_type: punchType,
        punch_time: new Date().toISOString(),
        location: punchContextLocation(context, geofenceResult, locationUnavailable),
        device_info: context?.device_info,
        photoBlob,
      };

      // Clear any stale failure alert as soon as a mutation actually fires
      // (retry or a brand-new confirmed punch) — merely initiating/cancelling
      // a new attempt (without reaching this point) must not clear it.
      setFailedPunch(null);

      mutatePunch(payload);
    });
  };

  const handleSkipVerification = () => {
    // Allow punch without photo
    handleConfirmPunch();
  };

  const handleTryAgain = () => {
    if (!failedPunch) return;

    // A stale payload (older than RETRY_MAX_AGE_MS) is discarded rather than
    // re-sent — the punch context (location, device info) it captured may no
    // longer be valid. Restart the normal punch flow instead.
    if (Date.now() - failedPunch.failedAt > RETRY_MAX_AGE_MS) {
      // EmployeeClock only ever builds clock_in/clock_out payloads (see
      // handleConfirmPunch), so this narrowing is safe at runtime — the
      // stored field type is the broader TimePunch['punch_type'] because
      // CreateTimePunchInput is shared with break-punch call sites elsewhere.
      const punchType = failedPunch.payload.punch_type;
      setFailedPunch(null);
      if (punchType === 'clock_in' || punchType === 'clock_out') {
        handleInitiatePunch(punchType);
      }
      return;
    }

    const payload = failedPunch.payload;
    // Capture whether focus was inside the alert (e.g. on the Try Again
    // button that's about to disappear) before clearing the state that
    // unmounts it — the layout effect below uses this to decide whether to
    // move focus to the main action button once the retry succeeds.
    focusMainActionAfterUnmountRef.current =
      failureAlertRef.current?.contains(document.activeElement) ?? false;
    setFailedPunch(null);

    mutatePunch(payload, /* resetFocusRef */ true);
  };

  if (!restaurantId) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <p className="text-muted-foreground">Please select a restaurant.</p>
      </div>
    );
  }

  if (employeeLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!employee) {
    return (
      <Card className="bg-gradient-to-br from-destructive/5 via-destructive/5 to-transparent border-destructive/10">
        <CardHeader>
          <div className="flex items-center gap-3">
            <AlertCircle className="h-6 w-6 text-destructive" />
            <div>
              <CardTitle className="text-2xl">Access Required</CardTitle>
              <CardDescription>Your account is not linked to an employee record.</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-muted-foreground">
            Please contact your manager to link your account to your employee profile.
          </p>
          {import.meta.env.DEV && (
            <div className="p-4 bg-muted rounded-lg text-sm space-y-2">
              <p className="font-semibold">Debug Info (dev mode only):</p>
              <p>Restaurant ID: {restaurantId}</p>
              <p>Looking for employee with user_id matching your auth account</p>
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  const isClockedIn = status?.is_clocked_in || false;

  const formatDistance = (meters: number | undefined): string => {
    if (meters === null || meters === undefined) return 'some distance';
    if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
    return `${Math.round(meters / 10) * 10} meters`;
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <Card className="bg-gradient-to-br from-primary/5 via-accent/5 to-transparent border-primary/10">
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-primary/10">
              <Clock className="h-6 w-6 text-primary transition-transform duration-300" />
            </div>
            <div>
              <CardTitle className="text-2xl bg-gradient-to-r from-primary to-accent bg-clip-text text-transparent">
                Time Clock
              </CardTitle>
              <CardDescription>Welcome, {employee.name}</CardDescription>
            </div>
          </div>
        </CardHeader>
      </Card>

      <EnableNotificationsBanner
        title="Turn on clock reminders"
        description="Get a reminder when you forget to clock in or out."
      />

      {/* Current Time Display */}
      <Card>
        <CardContent className="pt-6">
          <div className="text-center space-y-4">
            <div className="text-4xl sm:text-6xl font-bold tabular-nums">
              {format(currentTime, 'h:mm:ss a')}
            </div>
            <div className="text-base sm:text-xl text-muted-foreground">
              {format(currentTime, 'EEEE, MMMM d, yyyy')}
            </div>
            
            {/* Status Badge */}
            <div className="flex justify-center gap-2 mt-4">
              {statusLoading ? (
                <Skeleton className="h-8 w-32" />
              ) : isClockedIn ? (
                <Badge variant="default" className="text-lg px-4 py-2 bg-green-500/10 text-green-700 border-green-500/20">
                  <PlayCircle className="w-4 h-4 mr-2" />
                  Clocked In
                </Badge>
              ) : (
                <Badge variant="outline" className="text-lg px-4 py-2">
                  Clocked Out
                </Badge>
              )}
            </div>

            {/* Last Punch Info */}
            {status?.last_punch_time && (
              <p className="text-sm text-muted-foreground">
                Last action: {format(new Date(status.last_punch_time), 'h:mm a')}
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Persistent punch-failure alert (BUG-003) */}
      {failedPunch && (
        <Alert variant="destructive" ref={failureAlertRef}>
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Punch failed</AlertTitle>
          <AlertDescription className="space-y-3">
            <p>Your {failedPunch.payload.punch_type === 'clock_out' ? 'clock out' : 'clock in'} didn't go through. Please try again.</p>
            <Button
              size="sm"
              variant="outline"
              className="h-9 px-4 rounded-lg text-[13px] font-medium"
              onClick={handleTryAgain}
              disabled={createPunch.isPending}
            >
              Try Again
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Action Buttons */}
      <Card>
        <CardHeader>
          <CardTitle>Quick Actions</CardTitle>
          <CardDescription>Verify your identity for accurate time tracking</CardDescription>
        </CardHeader>
        <CardContent>
          {!isClockedIn ? (
            <Button
              ref={mainActionButtonRef}
              size="lg"
              className="h-24 text-xl w-full"
              onClick={() => handleInitiatePunch('clock_in')}
              disabled={createPunch.isPending || geofenceChecking}
            >
              <LogIn className="mr-2 h-6 w-6" />
              Clock In
            </Button>
          ) : (
            <Button
              ref={mainActionButtonRef}
              size="lg"
              variant="destructive"
              className="h-24 text-xl w-full"
              onClick={() => handleInitiatePunch('clock_out')}
              disabled={createPunch.isPending}
            >
              <LogOut className="mr-2 h-6 w-6" />
              Clock Out
            </Button>
          )}

          {/* Pending indicator: fills the closed-dialog dead zone while the
              punch mutation is in flight. */}
          {createPunch.isPending && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center justify-center gap-2 mt-3 text-[13px] text-muted-foreground"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Recording punch…
            </div>
          )}

          {/* Info about verification */}
          <Alert className="mt-4 bg-primary/5 border-primary/20">
            <Shield className="h-4 w-4 text-primary" />
            <AlertDescription className="text-sm">
              <strong>Why we verify:</strong> Your photo and location help ensure accurate time tracking and protect against time theft. 
              This keeps your hours fair and secure for payroll.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>

      {/* Today's Punches */}
      <Card>
        <CardHeader>
          <CardTitle>Today's Activity</CardTitle>
          <CardDescription>Your time punches for today</CardDescription>
        </CardHeader>
        <CardContent>
          {punches.length === 0 ? (
            <p className="text-center text-muted-foreground py-8">No punches recorded today</p>
          ) : (
            <div className="space-y-2">
              {punches.map((punch) => (
                <div
                  key={punch.id}
                  className="flex items-center justify-between p-3 rounded-lg border bg-card"
                >
                  <div className="flex items-center gap-3">
                    {punch.punch_type === 'clock_in' && <LogIn className="h-4 w-4 text-green-600" />}
                    {punch.punch_type === 'clock_out' && <LogOut className="h-4 w-4 text-red-600" />}
                    {punch.punch_type === 'break_start' && <Coffee className="h-4 w-4 text-yellow-600" />}
                    {punch.punch_type === 'break_end' && <PlayCircle className="h-4 w-4 text-blue-600" />}
                    <div>
                      <div className="font-medium">
                        {punch.punch_type.split('_').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')}
                      </div>
                      <div className="text-sm text-muted-foreground">
                        {format(new Date(punch.punch_time), 'h:mm:ss a')}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {punch.photo_path && <Camera className="h-4 w-4 text-green-600" aria-label="Photo verified" />}
                    {typeof punch.location?.latitude === 'number' ? (
                      <MapPin className="h-4 w-4 text-blue-600" aria-label="Location verified" />
                    ) : punch.location?.location_unavailable ? (
                      <MapPinOff className="h-4 w-4 text-muted-foreground" aria-label="Location unavailable" />
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Camera Verification Dialog */}
      <Dialog open={showCameraDialog} onOpenChange={(open) => {
        if (!open) {
          stopCamera();
          setShowCameraDialog(false);
          setPendingPunchType(null);
          setCapturedPhoto(null);
        }
      }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Camera className="h-5 w-5" />
              Verify Your Identity
            </DialogTitle>
            <DialogDescription>
              Take a quick selfie to confirm it's really you clocking in. This helps prevent time theft and ensures accurate payroll.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {/* Camera Preview or Captured Photo */}
            <div className="relative aspect-[4/3] bg-muted rounded-lg overflow-hidden">
              {!capturedPhoto ? (
                <>
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className="w-full h-full object-cover"
                  />
                  {!cameraStream && (
                    <div className="absolute inset-0 flex items-center justify-center bg-muted">
                      <div className="text-center space-y-2">
                        <Camera className="h-12 w-12 mx-auto text-muted-foreground" />
                        <p className="text-sm text-muted-foreground">Starting camera...</p>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <img src={capturedPhoto} alt="Captured selfie" className="w-full h-full object-cover" />
              )}
              <canvas ref={canvasRef} className="hidden" />
            </div>

            {/* Benefits of verification */}
            <div className="space-y-2 text-sm">
              <div className="flex items-start gap-2">
                <CheckCircle className="h-4 w-4 text-green-600 mt-0.5 flex-shrink-0" />
                <span><strong>Protects your earnings:</strong> Ensures only you can clock in with your account</span>
              </div>
              <div className="flex items-start gap-2">
                <CheckCircle className="h-4 w-4 text-green-600 mt-0.5 flex-shrink-0" />
                <span><strong>Accurate hours:</strong> Helps resolve any disputes about work time</span>
              </div>
              <div className="flex items-start gap-2">
                <CheckCircle className="h-4 w-4 text-green-600 mt-0.5 flex-shrink-0" />
                <span><strong>Fair for everyone:</strong> Prevents buddy punching and time theft</span>
              </div>
            </div>

            {/* Action Buttons */}
            <DialogFooter className="flex-col sm:flex-row gap-2">
              {!capturedPhoto ? (
                <>
                  <Button
                    variant="outline"
                    onClick={handleSkipVerification}
                    className="w-full sm:w-auto"
                  >
                    Skip Photo
                  </Button>
                  <Button
                    onClick={capturePhoto}
                    disabled={!cameraStream}
                    className="w-full sm:w-auto"
                  >
                    <Camera className="mr-2 h-4 w-4" />
                    Take Photo
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="outline"
                    onClick={retakePhoto}
                    className="w-full sm:w-auto"
                  >
                    Retake
                  </Button>
                  <Button
                    onClick={handleConfirmPunch}
                    disabled={createPunch.isPending}
                    className="w-full sm:w-auto"
                  >
                    <CheckCircle className="mr-2 h-4 w-4" />
                    {pendingPunchType === 'clock_out' ? 'Confirm & Clock Out' : 'Confirm & Clock In'}
                  </Button>
                </>
              )}
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      {/* Geofence Warning Dialog */}
      <AlertDialog open={geofenceWarning !== null} onOpenChange={(open) => {
        if (!open) handleCancelWarning();
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-amber-500/10 flex items-center justify-center">
                {geofenceWarning?.type === 'unavailable'
                  ? <MapPinOff className="h-5 w-5 text-amber-600" />
                  : <MapPin className="h-5 w-5 text-amber-600" />
                }
              </div>
              <div>
                <AlertDialogTitle className="text-[17px] font-semibold">
                  {geofenceWarning?.type === 'unavailable' ? 'Location Unavailable' : 'Location Warning'}
                </AlertDialogTitle>
              </div>
            </div>
          </AlertDialogHeader>
          <AlertDialogDescription className="text-[14px] text-muted-foreground">
            {geofenceWarning?.type === 'unavailable'
              ? "We couldn't verify your location. You can still clock in, but this will be flagged for manager review."
              : `You appear to be about ${formatDistance(geofenceWarning?.distanceMeters)} from the restaurant. Do you want to continue clocking in?`
            }
          </AlertDialogDescription>
          <AlertDialogFooter>
            <Button variant="outline" className="h-9 px-4 rounded-lg text-[13px] font-medium" onClick={handleCancelWarning}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="h-9 px-4 rounded-lg text-[13px] font-medium"
              onClick={handleProceedAfterWarning}
            >
              Continue Anyway
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default EmployeeClock;
