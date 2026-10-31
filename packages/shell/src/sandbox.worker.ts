// Every app worker starts here: the kernel's bootstrap locks the scope down,
// then imports the app module named in the worker's config.
import '@pipeline-os/kernel/sandbox/worker-bootstrap';
