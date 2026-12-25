package app.vafamily;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** Asks the server what is new, about every quarter of an hour. */
public final class Sync extends JobService {
    @Override
    public boolean onStartJob(final JobParameters job) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                new Phone(Sync.this).ask();
                jobFinished(job, false); // the next quarter of an hour comes anyway
            }
        }).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters job) {
        return false;
    }
}
