from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("users", "0042_workflow_wz_print_copies_3"),
    ]

    operations = [
        migrations.AddField(
            model_name="companyworkflowsettings",
            name="wz_print_duplicate",
            field=models.BooleanField(
                default=False,
                help_text="If True, print each WZ twice (oryginał + kopia).",
            ),
        ),
    ]
